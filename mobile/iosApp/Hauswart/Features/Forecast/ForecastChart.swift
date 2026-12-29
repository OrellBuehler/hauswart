import shared
import SwiftUI

/// What is agreed is filled, what is estimated is hatched: the two differ without the colour as well.
private struct ForecastFill: View {
    let certain: Bool

    var body: some View {
        if certain {
            Color.accentColor
        } else {
            Canvas { context, size in
                var stripes = Path()
                var x = -size.height
                while x < size.width {
                    stripes.move(to: CGPoint(x: x, y: size.height))
                    stripes.addLine(to: CGPoint(x: x + size.height, y: 0))
                    x += 5
                }
                context.stroke(stripes, with: .color(Color.accentColor.opacity(0.55)), lineWidth: 1.5)
                let frame = CGRect(origin: .zero, size: size).insetBy(dx: 0.5, dy: 0.5)
                context.stroke(Path(frame), with: .color(Color.accentColor.opacity(0.8)), lineWidth: 1)
            }
        }
    }
}

/// The key of the legend and of every row: filled, hatched, or half of each. It says nothing to VoiceOver, the text beside it does.
struct ForecastSwatch: View {
    let certainty: String

    var body: some View {
        HStack(spacing: 1) {
            if certainty != ForecastTextKt.CERTAINTY_ESTIMATED {
                ForecastFill(certain: true)
            }
            if certainty != ForecastTextKt.CERTAINTY_CERTAIN {
                ForecastFill(certain: false)
            }
        }
        .frame(width: 12, height: 12)
        .clipShape(RoundedRectangle(cornerRadius: 3))
        .accessibilityHidden(true)
    }
}

/// One column per month under a line at `top`; a tap selects the month whose payments stand below.
struct ForecastChart: View {
    let columns: [ForecastColumn]
    let top: String
    let selected: String?
    let onSelect: (String) -> Void

    fileprivate static let height: CGFloat = 160

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(top)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            HStack(alignment: .top, spacing: 0) {
                ForEach(columns, id: \.month) { column in
                    ForecastColumnView(column: column, selected: column.month == selected) {
                        onSelect(column.month)
                    }
                }
            }
            .background(alignment: .top) { grid }
        }
    }

    private var grid: some View {
        VStack(spacing: 0) {
            line(dashed: true)
            Spacer(minLength: 0)
            line(dashed: true)
            Spacer(minLength: 0)
            line(dashed: false)
        }
        .frame(height: Self.height)
        .accessibilityHidden(true)
    }

    private func line(dashed: Bool) -> some View {
        Canvas { context, size in
            var path = Path()
            path.move(to: CGPoint(x: 0, y: size.height / 2))
            path.addLine(to: CGPoint(x: size.width, y: size.height / 2))
            let style = StrokeStyle(lineWidth: 1, dash: dashed ? [4, 4] : [])
            context.stroke(path, with: .color(Color(uiColor: .separator)), style: style)
        }
        .frame(height: 1)
    }
}

private struct ForecastColumnView: View {
    let column: ForecastColumn
    let selected: Bool
    let onTap: () -> Void

    private static let gap: CGFloat = 2

    var body: some View {
        Button(action: onTap) {
            VStack(spacing: 0) {
                VStack(spacing: Self.gap) {
                    Spacer(minLength: 0)
                    if column.estimated > 0 {
                        ForecastFill(certain: false)
                            .frame(height: bar(column.estimated, atLeast: 4))
                            .clipShape(rounded(true))
                    }
                    if column.certain > 0 {
                        ForecastFill(certain: true)
                            .frame(height: bar(column.certain, atLeast: 2))
                            .clipShape(rounded(column.estimated == 0))
                    }
                }
                .frame(maxWidth: 24)
                .frame(height: ForecastChart.height)
                .padding(.horizontal, 5)
                Text(column.initial)
                    .font(selected ? .caption.weight(.bold) : .caption)
                    .foregroundStyle(selected ? Color.primary : Color.secondary)
                    .padding(.top, 4)
                Text(column.year.isEmpty ? " " : column.year)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .padding(.bottom, 4)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity)
            .background(selected ? Color(uiColor: .tertiarySystemFill) : Color.clear, in: RoundedRectangle(cornerRadius: 6))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(column.summary)
        .selectedTrait(selected)
    }

    private func bar(_ part: Float, atLeast: CGFloat) -> CGFloat {
        max(atLeast, (ForecastChart.height - 2 * Self.gap) * CGFloat(part))
    }

    private func rounded(_ top: Bool) -> UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: top ? 4 : 0, topTrailingRadius: top ? 4 : 0)
    }
}
