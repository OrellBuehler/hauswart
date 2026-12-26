import AppIntents
import SwiftUI
import WidgetKit

/// Where a tap leads: an address of the web app, which the app turns into its own screen. The system hands the links of a widget
/// to its app only, so the scheme is not registered and no other app can use it.
enum WidgetLink {
    static let tasks = link("/tasks")
    static let costs = link("/costs")
    static let appointments = link("/appointments")

    static func task(_ id: String) -> URL { link("/tasks/" + id) }

    static func appointment(_ id: String) -> URL { link("/appointments/" + id) }

    private static func link(_ path: String) -> URL {
        URL(string: "hauswart:" + path) ?? URL(fileURLWithPath: "/")
    }
}

/// `content` while there is something to show, else what the person has to do first.
struct Known<Content: View>: View {
    let entry: HouseholdEntry
    @ViewBuilder let content: (WidgetSnapshot, WidgetMoment) -> Content

    var body: some View {
        if let snapshot = entry.snapshot, let moment = entry.moment, !moment.stale {
            content(snapshot, moment)
        } else {
            Text(hint)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .minimumScaleFactor(0.7)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }

    private var hint: String {
        guard let snapshot = entry.snapshot else { return String(localized: "Open hauswart and sign in.") }
        return snapshot.signedIn ? snapshot.labels.stale : snapshot.labels.signIn
    }
}

struct WidgetHeading: View {
    let text: String
    let symbol: String

    var body: some View {
        Label(text, systemImage: symbol)
            .font(.caption.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .lineLimit(1)
            .widgetAccentable()
    }
}

/// A circle that fills at once when it is tapped: the system draws both states ahead, and the task leaves with the next drawing.
struct CheckStyle: ToggleStyle {
    let size: Font
    let label: String

    func makeBody(configuration: Configuration) -> some View {
        Image(systemName: configuration.isOn ? "checkmark.circle.fill" : "circle")
            .font(size)
            .foregroundStyle(configuration.isOn ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.secondary))
            .contentShape(Rectangle())
            .accessibilityLabel(label)
    }
}

/// The check button of a task, or a sign that the app has to ask for something first (an odometer reading).
struct TaskCheck: View {
    let task: WidgetTask
    let label: String
    var size: Font = .title3

    var body: some View {
        if task.checkable {
            let spoken = label + ": " + task.title
            Toggle(isOn: false, intent: CompleteTaskIntent(task: task)) {
                Text(spoken)
            }
            .toggleStyle(CheckStyle(size: size, label: spoken))
        } else {
            Image(systemName: "gauge.with.needle")
                .font(size)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
        }
    }
}

struct TaskLine: View {
    let task: WidgetTask
    let label: String

    var body: some View {
        HStack(spacing: 8) {
            TaskCheck(task: task, label: label)
            Link(destination: WidgetLink.task(task.id)) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(task.title)
                        .font(.subheadline)
                        .lineLimit(1)
                    if !task.detail.isEmpty {
                        Text(task.detail)
                            .font(.caption2)
                            .foregroundStyle(task.overdue ? AnyShapeStyle(Color.red) : AnyShapeStyle(.secondary))
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}

/// The first `limit` tasks, how many more there are, or that everything is done.
struct TaskList: View {
    let snapshot: WidgetSnapshot
    let moment: WidgetMoment
    let limit: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                WidgetHeading(text: snapshot.labels.today, symbol: "checklist")
                Spacer(minLength: 0)
                if moment.taskCount > limit {
                    Text("+" + String(moment.taskCount - limit))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
            }
            if moment.tasks.isEmpty {
                Text(moment.tasksText)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(moment.tasks.prefix(limit)) { task in
                    TaskLine(task: task, label: snapshot.labels.complete)
                }
            }
            Spacer(minLength: 0)
        }
    }
}

struct AppointmentBlock: View {
    let snapshot: WidgetSnapshot
    let appointment: WidgetAppointment?
    var lines = 2

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            WidgetHeading(text: snapshot.labels.nextAppointment, symbol: "calendar")
            if let appointment {
                Text(appointment.title)
                    .font(.subheadline.weight(.medium))
                    .lineLimit(lines)
                Text(appointment.whenText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            } else {
                Text(snapshot.labels.noAppointment)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct BalanceBlock: View {
    let snapshot: WidgetSnapshot
    var amountFont: Font = .headline

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            WidgetHeading(text: snapshot.labels.balance, symbol: "banknote")
            if let balance = snapshot.balance {
                Text(balance.label)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                if !balance.amount.isEmpty {
                    Text(balance.amount)
                        .font(amountFont)
                        .foregroundStyle(balance.tone == "overdue" ? Color.red : Color.green)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        .privacySensitive()
                }
            } else {
                Text(snapshot.labels.noBalance)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
