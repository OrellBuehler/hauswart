import SwiftUI
import WidgetKit

struct AppointmentWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ch.orellbuehler.hauswart.widgets.appointment", provider: HouseholdProvider()) { entry in
            AppointmentView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Next appointment")
        .description("What is planned next, and when.")
        .supportedFamilies([.systemSmall, .accessoryRectangular, .accessoryInline])
    }
}

private struct AppointmentView: View {
    let entry: HouseholdEntry
    @Environment(\.widgetFamily) private var family

    private var appointment: WidgetAppointment? { entry.moment?.appointment }

    var body: some View {
        content
            .widgetURL(appointment.map { WidgetLink.appointment($0.id) } ?? WidgetLink.appointments)
    }

    @ViewBuilder
    private var content: some View {
        switch family {
        case .accessoryInline:
            Label(inlineText, systemImage: "calendar")
        case .accessoryRectangular:
            Known(entry: entry) { snapshot, _ in
                AppointmentBlock(snapshot: snapshot, appointment: appointment, lines: 1)
            }
        default:
            Known(entry: entry) { snapshot, _ in
                VStack(alignment: .leading, spacing: 4) {
                    AppointmentBlock(snapshot: snapshot, appointment: appointment, lines: 3)
                    if let place = appointment?.place, !place.isEmpty {
                        Text(place)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                    Spacer(minLength: 0)
                }
            }
        }
    }

    private var inlineText: String {
        guard let appointment else { return entry.snapshot?.labels.noAppointment ?? "hauswart" }
        return appointment.whenText + " " + appointment.title
    }
}
