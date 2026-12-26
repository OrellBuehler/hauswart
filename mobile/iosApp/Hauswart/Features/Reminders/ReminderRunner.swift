import BackgroundTasks
import shared
import SwiftUI

/// Plans the reminders from the server's data and hands the plan to the notification center: when the
/// app comes to the foreground, after tasks or appointments changed, and in the background through
/// a `BGAppRefreshTask`, which also syncs the phone's contacts (`PhoneContactRunner`) and sends the outbox (`OutboxRunner`).
@MainActor
enum ReminderRunner {
    /// Must be listed under `BGTaskSchedulerPermittedIdentifiers` in project.yml.
    static let taskIdentifier = "ch.orellbuehler.hauswart.refresh"

    private static let sync = ReminderSync(app: AppEnv.app)
    private static let actions = ReminderActions(app: AppEnv.app)
    private static var watching: StoreSubscription?

    /// Plans now and replaces what is pending.
    static func syncNow() {
        ReminderCenter.clearSessionEnded()
        sync.run { plan in
            show(plan)
        }
    }

    /// Plans again whenever tasks or appointments change while the app runs. Call once.
    static func start() {
        guard watching == nil else { return }
        watching = sync.watch { plan in
            show(plan)
        }
    }

    /// Replaces what is pending with a new plan, and takes away what is on screen for a task that is settled by now.
    private static func show(_ plan: [PlannedReminder]) {
        ReminderCenter.apply(items(of: plan))
        ReminderCenter.removeTasks { sync.isSettled(taskId: $0, occurrenceKey: $1) }
    }

    /// Does what a button of a reminder says ("Erledigt", "Morgen"), usually while the app is closed: iOS starts it in the
    /// background for this and lets it sleep again after `done`. The request is on the device before it is sent, so when the
    /// time runs out it goes later (`OutboxRunner`).
    static func act(_ press: ReminderPress, done: @escaping () -> Void) {
        ReminderCenter.removeTasks { taskId, _ in taskId == press.taskId }
        let run = ButtonRun(done: done)
        run.begin()
        let pressed = PressedReminder(
            taskId: press.taskId,
            title: press.title,
            occurrenceKey: press.occurrenceKey,
            actions: press.actions
        )
        actions.run(action: press.action, pressed: pressed) { result in
            ReminderCenter.apply(items(of: result.plan))
            if let notice = result.notice {
                for item in items(of: [notice]) {
                    ReminderCenter.deliver(item)
                }
            }
            run.finish()
        }
    }

    /// Registers the buttons at launch: the titles are in the app's language, which the shared app sets.
    static func registerButtons() {
        _ = AppEnv.app
        ReminderCenter.registerButtons()
    }

    /// The time iOS gives the app for a pressed button. It ends once: with the result or when iOS says that the time is up.
    @MainActor
    private final class ButtonRun {
        private var done: (() -> Void)?
        private var time = UIBackgroundTaskIdentifier.invalid

        init(done: @escaping () -> Void) {
            self.done = done
        }

        func begin() {
            time = UIApplication.shared.beginBackgroundTask(withName: "reminder-button") {
                MainActor.assumeIsolated { self.finish() }
            }
        }

        func finish() {
            guard let done else { return }
            self.done = nil
            OutboxRunner.scheduleProcessing()
            done()
            if time != .invalid { UIApplication.shared.endBackgroundTask(time) }
        }
    }

    /// Takes everything away: the person signed out.
    static func signedOut() {
        sync.forget()
        ReminderCenter.cancelAll()
    }

    /// Registers the launch handler. Must run before the app finishes launching.
    static func registerBackgroundTask() {
        let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: .main) { task in
            MainActor.assumeIsolated {
                handle(task)
            }
        }
        if !registered {
            NSLog("background refresh could not be registered")
        }
        scheduleRefresh()
    }

    /// Asks for the next background run. The date is an earliest time, iOS picks the actual one.
    static func scheduleRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 6 * 60 * 60)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            NSLog("background refresh could not be scheduled: %@", error.localizedDescription)
        }
    }

    /// The background run that is going on, so that it is completed once only.
    private static var running: BGTask?

    private static func handle(_ task: BGTask) {
        scheduleRefresh()
        running = task
        // iOS ends the run when its time is up: complete the task, or the system holds it against the app.
        task.expirationHandler = {
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    AppEnv.app.replica.stop()
                    finish(task, success: false)
                }
            }
        }
        sync.run { plan in
            show(plan)
            // The server refused the token: nobody sees the app, so say that the person has to sign in again.
            if sync.sessionEnded {
                for item in items(of: [sync.sessionEndedNotice()]) {
                    ReminderCenter.deliver(item)
                }
            }
            WidgetRunner.refresh()
            // The same run brings the phone's contacts up to date; it cannot ask for permission here.
            PhoneContactRunner.syncNow(mayAsk: false) { _, _ in
                // And what was made without the server goes out now that the app is awake with a network.
                OutboxRunner.sendInBackground(replicaSeconds: OutboxRunner.refreshReplicaSeconds) {
                    ShareRunner.refreshPlaces()
                    finish(task, success: true)
                }
            }
        }
    }

    private static func finish(_ task: BGTask, success: Bool) {
        guard running === task else { return }
        running = nil
        task.setTaskCompleted(success: success)
    }

    private static func items(of plan: [PlannedReminder]) -> [ReminderItem] {
        plan.map { reminder in
            ReminderItem(
                id: reminder.id,
                fireAt: Date(timeIntervalSince1970: Double(reminder.fireAt) / 1000),
                title: reminder.title,
                body: reminder.body,
                linkKind: reminder.link.kind,
                linkId: reminder.link.id,
                actions: reminder.actions,
                occurrenceKey: reminder.occurrenceKey
            )
        }
    }
}

/// What the app opens when a reminder is tapped.
struct ReminderLinkSheet: View {
    let link: PendingReminderLink
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        RouteStack {
            content
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("common_close")) { dismiss() }
                    }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let route = Route.from(link: AppLink(kind: link.kind, id: link.linkId, part: nil)) {
            destination(for: route)
        } else {
            Color.clear.onAppear { dismiss() }
        }
    }
}
