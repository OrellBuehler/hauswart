import SwiftUI
import UserNotifications

/// A reminder as the notification center needs it. The shared module hands over `PlannedReminder`s;
/// `ReminderRunner` turns them into these, so this file does not need the shared framework.
struct ReminderItem {
    let id: String
    let fireAt: Date
    let title: String
    let body: String
    let linkKind: String
    let linkId: String?
    /// The buttons ("done", "tomorrow"); only the reminder of one task has any, and its body is the title of the task.
    let actions: [String]
    let occurrenceKey: String?
}

/// A button of a reminder that was pressed, with what the notification says about the task.
struct ReminderPress {
    let action: String
    let taskId: String
    let title: String
    let occurrenceKey: String?
    let actions: [String]
}

/// A link that came with a tapped notification and waits until the main screen opens it.
struct PendingReminderLink: Identifiable, Equatable {
    let id = UUID()
    let kind: String
    let linkId: String?
}

@MainActor
final class ReminderInbox: ObservableObject {
    static let shared = ReminderInbox()
    @Published var pending: PendingReminderLink?

    func offer(kind: String, linkId: String?) {
        pending = PendingReminderLink(kind: kind, linkId: linkId)
    }
}

enum ReminderUserInfo {
    static let kind = "linkKind"
    static let linkId = "linkId"
    static let actions = "actions"
    static let occurrenceKey = "occurrenceKey"
    /// Only a push of the server has it: the page of the web app it is about.
    static let pushUrl = "url"
}

/// The local notifications: the plan replaces what is pending, and the permission is asked here.
@MainActor
enum ReminderCenter {
    /// iOS keeps 64 pending requests; the plan has at most 60.
    private static let maxPending = 60

    /// The buttons a reminder can have. The system finds them by the category of a notification, and shows the titles the app
    /// registered last: call it at the start and with every plan, so that they follow the language.
    static func registerButtons() {
        let done = UNNotificationAction(identifier: "done", title: tr("task_complete"), options: [])
        let tomorrow = UNNotificationAction(identifier: "tomorrow", title: tr("snooze_tomorrow"), options: [])
        let sets = [[done, tomorrow], [done], [tomorrow]]
        let categories = sets.map { actions in
            UNNotificationCategory(
                identifier: category(actions.map(\.identifier)),
                actions: actions,
                intentIdentifiers: [],
                options: []
            )
        }
        UNUserNotificationCenter.current().setNotificationCategories(Set(categories))
    }

    private static func category(_ actions: [String]) -> String {
        "task." + actions.joined(separator: ".")
    }

    private static func content(of item: ReminderItem) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = item.title
        content.body = item.body
        content.sound = .default
        var info: [String: Any] = [ReminderUserInfo.kind: item.linkKind]
        if let linkId = item.linkId { info[ReminderUserInfo.linkId] = linkId }
        if !item.actions.isEmpty {
            content.categoryIdentifier = category(item.actions)
            info[ReminderUserInfo.actions] = item.actions
            if let key = item.occurrenceKey { info[ReminderUserInfo.occurrenceKey] = key }
        }
        content.userInfo = info
        return content
    }

    /// Takes the reminders of tasks that are on screen away for which `gone` (task, occurrence) holds: they are settled, and
    /// their button would do it a second time.
    static func removeTasks(where gone: @escaping @MainActor (String, String?) -> Bool) {
        UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
            let shown = delivered.compactMap { notification -> (id: String, taskId: String, occurrence: String?)? in
                let request = notification.request
                let info = request.content.userInfo
                guard info[ReminderUserInfo.actions] != nil, let taskId = info[ReminderUserInfo.linkId] as? String else { return nil }
                return (request.identifier, taskId, info[ReminderUserInfo.occurrenceKey] as? String)
            }
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    let ids = shown.filter { gone($0.taskId, $0.occurrence) }.map(\.id)
                    UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
                }
            }
        }
    }

    static func apply(_ items: [ReminderItem]) {
        registerButtons()
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        let now = Date()
        for item in items.prefix(maxPending) {
            // A reminder that is due already is delivered at once (a nil trigger).
            var trigger: UNNotificationTrigger?
            if item.fireAt > now.addingTimeInterval(1) {
                let parts: Set<Calendar.Component> = [.year, .month, .day, .hour, .minute, .second]
                trigger = UNCalendarNotificationTrigger(
                    dateMatching: Calendar.current.dateComponents(parts, from: item.fireAt),
                    repeats: false
                )
            }
            let request = UNNotificationRequest(identifier: item.id, content: content(of: item), trigger: trigger)
            center.add(request) { error in
                if let error { NSLog("reminder could not be scheduled: %@", error.localizedDescription) }
            }
        }
    }

    /// The identifier of the notice that the session ended (`ReminderSync.SESSION_ENDED_ID`). Signing out
    /// leaves it, because it is delivered while the session is being cleared.
    private static let sessionEndedId = "session_ended"

    static func cancelAll() {
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        let keep = sessionEndedId
        center.getDeliveredNotifications { delivered in
            let ids = delivered.map { $0.request.identifier }.filter { $0 != keep }
            center.removeDeliveredNotifications(withIdentifiers: ids)
        }
    }

    /// Takes the notice that the session ended away: the person is signed in again.
    static func clearSessionEnded() {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [sessionEndedId])
    }

    /// Delivers `item` at once, without touching what is pending.
    static func deliver(_ item: ReminderItem) {
        let request = UNNotificationRequest(identifier: item.id, content: content(of: item), trigger: nil)
        UNUserNotificationCenter.current().add(request) { error in
            if let error { NSLog("notification could not be delivered: %@", error.localizedDescription) }
        }
    }

    /// The system's answer as the settings store names it: "granted", "denied" or "undetermined".
    static func permission(granted: String, denied: String, undetermined: String, done: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let value: String = switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: granted
            case .denied: denied
            default: undetermined
            }
            DispatchQueue.main.async { done(value) }
        }
    }

    /// Shows the system's permission dialog; `done` is called afterwards.
    static func requestPermission(done: @escaping () -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, error in
            if let error { NSLog("notification permission failed: %@", error.localizedDescription) }
            DispatchQueue.main.async { done() }
        }
    }
}

/// Shows banners while the app is open, opens the link of a tapped notification and does what a pressed button says.
///
/// A retained singleton: `UNUserNotificationCenter.delegate` is a weak reference. It is assigned at
/// launch (`AppDelegate`), because a tap that starts the app is delivered right after.
final class ReminderNotificationDelegate: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    static let shared = ReminderNotificationDelegate()

    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        if notification.request.trigger is UNPushNotificationTrigger {
            DispatchQueue.main.async {
                MainActor.assumeIsolated { PushRunner.arrived() }
            }
        }
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        if let url = info[ReminderUserInfo.pushUrl] as? String {
            DispatchQueue.main.async {
                MainActor.assumeIsolated { PushRunner.open(url) }
                completionHandler()
            }
            return
        }
        let kind = info[ReminderUserInfo.kind] as? String
        let linkId = info[ReminderUserInfo.linkId] as? String
        if response.actionIdentifier != UNNotificationDefaultActionIdentifier {
            guard let linkId else { return completionHandler() }
            let press = ReminderPress(
                action: response.actionIdentifier,
                taskId: linkId,
                title: response.notification.request.content.body,
                occurrenceKey: info[ReminderUserInfo.occurrenceKey] as? String,
                actions: info[ReminderUserInfo.actions] as? [String] ?? []
            )
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    ReminderRunner.act(press, done: completionHandler)
                }
            }
            return
        }
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                // The home screen is the root of the first tab: a tap on the notice that the session ended opens nothing.
                if let kind, kind != "home" { ReminderInbox.shared.offer(kind: kind, linkId: linkId) }
            }
            completionHandler()
        }
    }
}
