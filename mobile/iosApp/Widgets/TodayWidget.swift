import SwiftUI
import WidgetKit

/// The tasks that are due, with a button to complete each; the larger sizes add the next appointment and the balance.
struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ch.orellbuehler.hauswart.widgets.today", provider: HouseholdProvider()) { entry in
            TodayView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Today")
        .description("The tasks that are due, the next appointment and the balance.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

private struct TodayView: View {
    let entry: HouseholdEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryInline:
            Label(inlineText, systemImage: "checklist")
                .widgetURL(WidgetLink.tasks)
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Image(systemName: "checklist")
                        .font(.caption)
                    Text(countText)
                        .font(.title3.weight(.semibold))
                }
            }
            .widgetURL(WidgetLink.tasks)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(inlineText)
        case .accessoryRectangular:
            Known(entry: entry) { snapshot, moment in rectangle(snapshot, moment) }
                .widgetURL(WidgetLink.tasks)
        case .systemMedium:
            Known(entry: entry) { snapshot, moment in
                HStack(alignment: .top, spacing: 14) {
                    TaskList(snapshot: snapshot, moment: moment, limit: 3)
                    VStack(alignment: .leading, spacing: 10) {
                        appointment(snapshot, moment)
                        balance(snapshot)
                        Spacer(minLength: 0)
                    }
                    .frame(width: 120)
                }
            }
            .widgetURL(WidgetLink.tasks)
        case .systemLarge:
            Known(entry: entry) { snapshot, moment in
                VStack(alignment: .leading, spacing: 10) {
                    TaskList(snapshot: snapshot, moment: moment, limit: 6)
                    Divider()
                    HStack(alignment: .top, spacing: 14) {
                        appointment(snapshot, moment)
                        balance(snapshot)
                    }
                }
            }
            .widgetURL(WidgetLink.tasks)
        default:
            Known(entry: entry) { snapshot, moment in
                TaskList(snapshot: snapshot, moment: moment, limit: 3)
            }
            .widgetURL(WidgetLink.tasks)
        }
    }

    private var countText: String {
        guard let moment = entry.moment, !moment.stale else { return "–" }
        return String(moment.taskCount)
    }

    private var inlineText: String {
        guard let moment = entry.moment, !moment.stale else { return "hauswart" }
        return moment.tasksText
    }

    private func appointment(_ snapshot: WidgetSnapshot, _ moment: WidgetMoment) -> some View {
        Link(destination: moment.appointment.map { WidgetLink.appointment($0.id) } ?? WidgetLink.appointments) {
            AppointmentBlock(snapshot: snapshot, appointment: moment.appointment, lines: 1)
        }
    }

    private func balance(_ snapshot: WidgetSnapshot) -> some View {
        Link(destination: WidgetLink.costs) {
            BalanceBlock(snapshot: snapshot)
        }
    }

    /// The Lock Screen has room for the count and the first two tasks.
    private func rectangle(_ snapshot: WidgetSnapshot, _ moment: WidgetMoment) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(moment.tasksText)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
                .widgetAccentable()
            ForEach(moment.tasks.prefix(2)) { task in
                HStack(spacing: 5) {
                    TaskCheck(task: task, label: snapshot.labels.complete, size: .body)
                    Text(task.title)
                        .font(.caption)
                        .lineLimit(1)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}
