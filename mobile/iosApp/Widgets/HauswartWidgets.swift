import SwiftUI
import WidgetKit

@main
struct HauswartWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        AppointmentWidget()
        BalanceWidget()
        if #available(iOS 18.0, *) {
            CostControl()
            ReceiptControl()
            ScanControl()
        }
    }
}

/// What a widget draws: the app's texts and what holds at `date`. Without a snapshot the app was never opened.
struct HouseholdEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
    let moment: WidgetMoment?
}

/// The app wrote down what every widget shows for the days to come, so the timeline is that list from now on. The app asks
/// for a new one whenever it wrote again.
struct HouseholdProvider: TimelineProvider {
    func placeholder(in _: Context) -> HouseholdEntry {
        Sample.entry
    }

    func getSnapshot(in context: Context, completion: @escaping (HouseholdEntry) -> Void) {
        let entry = entries().first
        if context.isPreview, entry?.moment == nil {
            completion(Sample.entry)
        } else {
            completion(entry ?? HouseholdEntry(date: Date(), snapshot: nil, moment: nil))
        }
    }

    func getTimeline(in _: Context, completion: @escaping (Timeline<HouseholdEntry>) -> Void) {
        completion(Timeline(entries: entries(), policy: .never))
    }

    private func entries() -> [HouseholdEntry] {
        let now = Date()
        let written = WidgetFile.read()
        guard let snapshot = written, !snapshot.moments.isEmpty else {
            return [HouseholdEntry(date: now, snapshot: written, moment: nil)]
        }
        let current = snapshot.moments.lastIndex { $0.date <= now } ?? 0
        return snapshot.moments[current...].map { moment in
            HouseholdEntry(date: max(now, moment.date), snapshot: snapshot, moment: moment)
        }
    }
}

/// What the gallery shows before the app was opened, in the phone's language.
enum Sample {
    static var entry: HouseholdEntry {
        let moment = WidgetMoment(
            from: 0,
            tasks: [
                task("1", String(localized: "Clean the air filter")),
                task("2", String(localized: "Water the plants")),
                task("3", String(localized: "Take out the paper")),
            ],
            taskCount: 3,
            tasksText: String(localized: "3 tasks are due"),
            appointment: WidgetAppointment(
                id: "",
                title: String(localized: "Boiler service"),
                whenText: String(localized: "Tomorrow, 09:00"),
                place: ""
            ),
            stale: false
        )
        let labels = WidgetLabels(
            today: String(localized: "Today"),
            nextAppointment: String(localized: "Next appointment"),
            noAppointment: "",
            balance: String(localized: "Balance"),
            noBalance: "",
            complete: "",
            signIn: "",
            stale: ""
        )
        let label = String(localized: "You get")
        let balance = WidgetBalance(label: label, amount: "CHF 42.00", text: label + " CHF 42.00", tone: "ok")
        let snapshot = WidgetSnapshot(version: WidgetSnapshot.version, signedIn: true, labels: labels, balance: balance, moments: [moment])
        return HouseholdEntry(date: Date(), snapshot: snapshot, moment: moment)
    }

    private static func task(_ id: String, _ title: String) -> WidgetTask {
        WidgetTask(id: id, title: title, detail: "", overdue: false, occurrenceKey: nil, checkable: true)
    }
}
