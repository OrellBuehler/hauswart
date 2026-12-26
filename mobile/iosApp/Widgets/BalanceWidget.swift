import SwiftUI
import WidgetKit

struct BalanceWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ch.orellbuehler.hauswart.widgets.balance", provider: HouseholdProvider()) { entry in
            BalanceView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Balance")
        .description("What you get or owe across all books.")
        .supportedFamilies([.systemSmall, .accessoryRectangular])
    }
}

private struct BalanceView: View {
    let entry: HouseholdEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Known(entry: entry) { snapshot, _ in
            VStack(alignment: .leading, spacing: 0) {
                BalanceBlock(snapshot: snapshot, amountFont: family == .systemSmall ? .title2.weight(.semibold) : .headline)
                if family == .systemSmall { Spacer(minLength: 0) }
            }
        }
        .widgetURL(WidgetLink.costs)
    }
}
