import BackgroundTasks
import Network
import shared
import SwiftUI
import UIKit

/// Sends what waits in the outbox (entries, receipts and changes made without the server): when the device gets a
/// connection and the app is open (`NWPathMonitor`, `RootView`; the copy of the server's data is brought up to date with it), for a moment after the app went to the background, and
/// in the background through a `BGProcessingTask` that iOS starts when it likes (it decides the time, and may not at all:
/// low power mode, an app the person never opens, a task that was ended early). The sending itself is in the shared module.
@MainActor
enum OutboxRunner {
    /// Must be listed under `BGTaskSchedulerPermittedIdentifiers` in project.yml, and `processing` under `UIBackgroundModes`.
    static let taskIdentifier = "ch.orellbuehler.hauswart.outbox"

    private static var monitor: NWPathMonitor?
    private static var running: BGProcessingTask?
    private static var background = UIBackgroundTaskIdentifier.invalid

    /// Starts listening for a connection. Call once. The monitor reports once at the start, which tries the outbox then.
    static func start() {
        guard monitor == nil else { return }
        let watcher = NWPathMonitor()
        watcher.pathUpdateHandler = { path in
            guard path.status == .satisfied else { return }
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    syncNow()
                }
            }
        }
        watcher.start(queue: DispatchQueue(label: "ch.orellbuehler.hauswart.outbox.network"))
        monitor = watcher
    }

    /// Tries to send what waits, now, and lets screens that could not reach the server load again once it answers.
    /// When nothing waits afterwards, the run that iOS was asked for is not needed any more and is taken back.
    static func syncNow() {
        AppEnv.app.outbox.sendAndWait { _ in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    if AppEnv.app.outbox.pendingCount == 0 {
                        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskIdentifier)
                    }
                }
            }
        }
        AppEnv.app.connectionMayBeBack()
        AppEnv.app.replica.sync()
    }

    /// Registers the launch handler of the processing task. Must run before the app finishes launching.
    static func registerBackgroundTask() {
        let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: .main) { task in
            MainActor.assumeIsolated {
                guard let processing = task as? BGProcessingTask else {
                    task.setTaskCompleted(success: false)
                    return
                }
                handle(processing)
            }
        }
        if !registered {
            NSLog("background sending could not be registered")
        }
    }

    /// Asks iOS for a run once there is a network, while something waits; takes the request back when nothing does.
    static func scheduleProcessing() {
        guard AppEnv.app.outbox.pendingCount > 0 else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskIdentifier)
            return
        }
        let request = BGProcessingTaskRequest(identifier: taskIdentifier)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            NSLog("background sending could not be scheduled: %@", error.localizedDescription)
        }
    }

    /// The app goes to the background: asks iOS for a little time to finish sending what waits, and for a later run.
    static func appWentToBackground() {
        guard AppEnv.app.outbox.pendingCount > 0 else { return }
        scheduleProcessing()
        guard background == .invalid else { return }
        background = UIApplication.shared.beginBackgroundTask(withName: taskIdentifier) {
            // iOS calls this on the main thread when the time is up and ends the app if the task is still open when it returns:
            // the task is ended here, not on a later turn of the run loop.
            MainActor.assumeIsolated {
                AppEnv.app.replica.stop()
                endBackgroundTime()
            }
        }
        guard background != .invalid else { return }
        AppEnv.app.outbox.sendAndWait { _ in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    endBackgroundTime()
                }
            }
        }
    }

    /// Time the copy on the device gets in the background refresh task (iOS gives it about 30 seconds in all) and in the processing task.
    static let refreshReplicaSeconds: Int64 = 20
    static let processingReplicaSeconds: Int64 = 180

    /// Sends what waits, then brings the copy on the device up to date for at most `replicaSeconds` (it stops cleanly there and goes on
    /// at the next run), and says when that is over; asks for a later run when something is left to send. For the background refresh
    /// and the processing task, which have the app awake anyway.
    static func sendInBackground(replicaSeconds: Int64, done: @escaping () -> Void) {
        AppEnv.app.outbox.sendAndWait { remaining in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    if (remaining as NSNumber).intValue > 0 {
                        scheduleProcessing()
                    }
                    AppEnv.app.replica.syncAndWait(deadlineSeconds: replicaSeconds) {
                        DispatchQueue.main.async {
                            MainActor.assumeIsolated {
                                done()
                            }
                        }
                    }
                }
            }
        }
    }

    /// Ends the background time once: the expiration handler and the end of the send both come here, in either order.
    private static func endBackgroundTime() {
        let task = background
        guard task != .invalid else { return }
        background = .invalid
        UIApplication.shared.endBackgroundTask(task)
    }

    private static func handle(_ task: BGProcessingTask) {
        running = task
        // iOS ends the run when its time is up: complete the task, or the system holds it against the app.
        task.expirationHandler = {
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    AppEnv.app.replica.stop()
                    scheduleProcessing()
                    finish(task, success: false)
                }
            }
        }
        sendInBackground(replicaSeconds: processingReplicaSeconds) {
            finish(task, success: true)
        }
    }

    private static func finish(_ task: BGProcessingTask, success: Bool) {
        guard running === task else { return }
        running = nil
        task.setTaskCompleted(success: success)
    }
}
