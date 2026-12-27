import Foundation

/// What the widgets show, as the shared module writes it (`WidgetModels.kt` says what each value means; the names are the same).
struct WidgetSnapshot: Decodable {
    /// `WIDGET_VERSION` of the shared module.
    static let version = 1

    let version: Int
    let signedIn: Bool
    let labels: WidgetLabels
    let balance: WidgetBalance?
    let moments: [WidgetMoment]
}

struct WidgetMoment: Decodable {
    let from: Double
    let tasks: [WidgetTask]
    let taskCount: Int
    let tasksText: String
    let appointment: WidgetAppointment?
    let stale: Bool

    var date: Date { Date(timeIntervalSince1970: from / 1000) }
}

struct WidgetTask: Decodable, Identifiable {
    let id: String
    let title: String
    let detail: String
    let overdue: Bool
    let occurrenceKey: String?
    let checkable: Bool
}

struct WidgetAppointment: Decodable {
    let id: String
    let title: String
    let whenText: String
    let place: String
}

struct WidgetBalance: Decodable {
    let label: String
    let amount: String
    let text: String
    let tone: String
}

struct WidgetLabels: Decodable {
    let today: String
    let nextAppointment: String
    let noAppointment: String
    let balance: String
    let noBalance: String
    let complete: String
    let signIn: String
    let stale: String
}

/// The one file the app writes for the widgets, in the shared folder. It can be read while the phone is locked (after it was
/// unlocked once since it started), or the Lock Screen would show nothing.
enum WidgetFile {
    private static var url: URL? { AppGroup.folder?.appendingPathComponent("widgets.json") }

    /// Says whether the file is new; the same text again is no reason to draw the widgets again.
    static func write(_ text: String) -> Bool {
        guard let url else { return false }
        let data = Data(text.utf8)
        if (try? Data(contentsOf: url)) == data { return false }
        do {
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return true
        } catch {
            NSLog("the widgets' file could not be written: %@", error.localizedDescription)
            return false
        }
    }

    static func read() -> WidgetSnapshot? {
        guard let url, let data = try? Data(contentsOf: url) else { return nil }
        do {
            let snapshot = try JSONDecoder().decode(WidgetSnapshot.self, from: data)
            return snapshot.version == WidgetSnapshot.version ? snapshot : nil
        } catch {
            NSLog("the widgets' file could not be read: %@", error.localizedDescription)
            return nil
        }
    }
}
