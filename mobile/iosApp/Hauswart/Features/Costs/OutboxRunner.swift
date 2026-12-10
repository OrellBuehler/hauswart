import Network
import shared
import SwiftUI

/// Sends what waits in the outbox (entries and receipts made without the server) when the device gets a connection.
/// `RootView` does it when the app comes forward; the sending itself is in the shared module.
@MainActor
enum OutboxRunner {
    private static var monitor: NWPathMonitor?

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
    static func syncNow() {
        AppEnv.app.outbox.sendNow()
        AppEnv.app.connectionMayBeBack()
    }
}
