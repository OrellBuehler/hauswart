import shared
import UIKit

/// Push on this iPhone: asks the system for permission and Apple for the phone's address, which `PhonePush` sends to the
/// household's server. A push that arrives is shown by iOS; `ReminderNotificationDelegate` hands a tap over to `open`.
@MainActor
enum PushRunner {
    // Which of Apple's services knows the address: a build run from Xcode is signed for the test one, TestFlight and the App
    // Store for the real one (`aps-environment`).
    #if DEBUG
    private static let environment = "sandbox"
    #else
    private static let environment = "production"
    #endif

    private static var push: PhonePush { AppEnv.app.push }

    static func switchOn() {
        push.switchOn()
        ReminderCenter.requestPermission {
            checkPermission(register: true)
        }
    }

    /// Looks whether the system still allows notifications. `register` also asks Apple for the address when it does.
    static func checkPermission(register: Bool = false) {
        ReminderCenter.permission(granted: "granted", denied: "denied", undetermined: "undetermined") { value in
            push.allowed(value: value != "denied")
            if register, value != "denied" { renew() }
        }
    }

    /// Asks Apple for the address, which may have changed since the last start. Does nothing while push is off.
    static func renew() {
        if push.wanted { UIApplication.shared.registerForRemoteNotifications() }
    }

    /// Nobody is signed in. The server may not know it yet (the person signed out without a connection): iOS shows nothing it sends.
    static func signedOut() {
        UIApplication.shared.unregisterForRemoteNotifications()
    }

    static func registered(_ address: Data) {
        push.address(token: address.map { String(format: "%02x", $0) }.joined(), environment: environment)
    }

    static func failed(_ error: Error) {
        NSLog("no address for push: %@", error.localizedDescription)
        push.failed()
    }

    static func arrived() {
        push.arrived()
    }

    /// Opens what a tapped push is about. The home screen is the root of the first tab, so there is nothing to open for it.
    static func open(_ url: String) {
        guard let link = AppLinkKt.routeForUrl(url: url), link.kind != "home" else { return }
        ReminderInbox.shared.offer(kind: link.kind, linkId: link.id)
    }
}
