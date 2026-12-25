import shared
import SwiftUI

/// The categories to pick from; while none is picked the first row asks for one.
func categoryChoices(_ options: [CostOption], selected: String) -> [Choice] {
    let choices = options.map { Choice(value: $0.value, label: $0.label) }
    return selected.isEmpty ? [Choice(value: "", label: tr("cost_category_choose"))] + choices : choices
}

/// A tappable pill; tinted while it is chosen.
struct ChipButton: View {
    let label: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(label)
                .font(.subheadline)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .foregroundStyle(selected ? Color.accentColor : Color.primary)
                .background(
                    selected ? Color.accentColor.opacity(0.18) : Color.secondary.opacity(0.12),
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
        .selectedTrait(selected)
    }
}

/// Chips that wrap onto several lines. `isSelected` says which are on, `onTap` is called with a chip's value.
struct CostChipGrid: View {
    let options: [Choice]
    let isSelected: (String) -> Bool
    let onTap: (String) -> Void

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(options, id: \.value) { option in
                ChipButton(label: option.label, selected: isSelected(option.value)) {
                    onTap(option.value)
                }
            }
        }
    }
}

/// Places its views next to each other, each as wide as it wants to be, and starts a new line when one no longer fits.
/// A view wider than a whole line is cut to the line.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let offered = proposal.width ?? .infinity
        let frames = arrange(subviews, width: offered)
        // The whole width on offer, so that placing the views breaks the lines where measuring did.
        return CGSize(
            width: offered.isFinite ? offered : frames.map(\.maxX).max() ?? 0,
            height: frames.map(\.maxY).max() ?? 0
        )
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        for (subview, frame) in zip(subviews, arrange(subviews, width: bounds.width)) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(frame.size)
            )
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
        var frames: [CGRect] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var lineHeight: CGFloat = 0
        for subview in subviews {
            let wanted = subview.sizeThatFits(.unspecified)
            let size = wanted.width > width
                ? subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
                : wanted
            if x > 0, x + size.width > width {
                x = 0
                y += lineHeight + spacing
                lineHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return frames
    }
}

/// The switcher at the top of the costs screens: one row of chips that scrolls sideways.
struct BookChips: View {
    let options: [Choice]
    let selected: String
    let onSelect: (String) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(options, id: \.value) { option in
                    ChipButton(label: option.label, selected: option.value == selected) {
                        onSelect(option.value)
                    }
                }
            }
            .padding(.horizontal, 16)
        }
    }
}

/// "All books" first, then every book of the switcher.
func bookChoices(_ books: [BookOption]) -> [Choice] {
    [Choice(value: "", label: tr("costbook_all"))] + books.map { Choice(value: $0.id, label: $0.name) }
}

/// A line of text in the colour of a tone the shared module names.
struct ToneLabel: View {
    let text: String
    let tone: String
    var font: Font = .body

    var body: some View {
        Text(text)
            .font(font)
            .foregroundStyle(Tone.color(tone))
    }
}

/// The badges and tags of an entry in one row.
struct CostBadges: View {
    let badges: [CostBadge]
    let tags: [TagView]

    var body: some View {
        if !badges.isEmpty || !tags.isEmpty {
            FlowLayout(spacing: 6) {
                ForEach(badges, id: \.text) { badge in
                    Badge(text: badge.text, color: Tone.color(badge.tone))
                }
                ForEach(tags, id: \.id) { tag in
                    Badge(text: tag.name)
                }
            }
        }
    }
}

/// One entry of the list.
struct CostRowLine: View {
    let row: CostRowView

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .lineLimit(2)
                Text(row.meta)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if !row.place.isEmpty {
                    Text(row.place)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                CostBadges(badges: row.badges, tags: row.tags)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(row.amount)
                    .foregroundStyle(row.refund ? Tone.green : Color.primary)
                    .lineLimit(1)
                Text(row.payer)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }
}

/// A line of a form that names its section.
struct FormHeading: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .textCase(nil)
    }
}

/// "Tie to a bank transaction": the pending transactions of the finance app that fit the entry as typed. Sections
/// of a `Form`; tapping a transaction chooses it, tapping it again lets go. Nothing shows while there is nothing to
/// pick and nothing failed.
struct BankMatchesSection: View {
    let matches: MatchesView
    let onChoose: (String) -> Void
    let onRetry: () -> Void

    var body: some View {
        if matches.visible {
            Section {
                if matches.failed {
                    Text(tr("match_error_load"))
                        .font(.subheadline)
                    Button(matches.retryLabel) { onRetry() }
                } else {
                    Text(matches.description_)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    ForEach(matches.items, id: \.id) { item in
                        Button {
                            onChoose(item.id)
                        } label: {
                            HStack(alignment: .top, spacing: 12) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title)
                                        .foregroundStyle(Color.primary)
                                        .lineLimit(2)
                                    Text(item.booked)
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                    if item.chosen {
                                        Text(tr("match_chosen"))
                                            .font(.footnote.weight(.semibold))
                                            .foregroundStyle(Color.accentColor)
                                    }
                                }
                                Spacer()
                                Text(item.amount)
                                    .foregroundStyle(Color.primary)
                                if item.chosen {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(Color.accentColor)
                                }
                            }
                        }
                        .accessibilityLabel(item.label)
                    }
                }
            } header: {
                FormHeading(text: matches.title)
            }
        }
        if matches.released {
            Section {
                Text(matches.releasedNote)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        if let error = matches.error {
            Section {
                FieldError(text: error)
            }
        }
    }
}

/// Place it inside a `Section`: every part is a row of its own.
struct CustomSplitEditor: View {
    let split: CustomSplitView
    let error: String?
    let onSplitBy: (String) -> Void
    let onValue: (String, String) -> Void
    let onSpread: () -> Void
    let onRest: (String) -> Void

    var body: some View {
        Group {
            Picker(tr("cost_shares_by"), selection: splitByBinding) {
                ForEach(split.options, id: \.value) { option in
                    Text(option.label).tag(option.value)
                }
            }
            .pickerStyle(.segmented)
            if let warning = split.warning {
                Text(warning)
                    .font(.footnote)
                    .foregroundStyle(Tone.red)
            }
            ForEach(split.fields, id: \.userId) { field in
                if split.byAmount {
                    MoneyEntry(label: field.label, text: valueBinding(field), currency: split.currency)
                } else {
                    TextEntry(
                        label: field.label,
                        text: valueBinding(field),
                        keyboard: split.byParts ? .numberPad : .decimalPad
                    )
                }
                if let shown = field.shownAmount {
                    Text(shown)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                if let rest = field.restLabel {
                    Button(rest) { onRest(field.userId) }
                        .buttonStyle(.borderless)
                }
            }
            if split.canSpread {
                Button(split.spreadLabel) { onSpread() }
                    .buttonStyle(.borderless)
            }
            if let status = split.status {
                Text(status)
                    .font(.footnote)
                    .foregroundStyle(split.ok ? Color.secondary : Tone.red)
            }
            if let note = split.note {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            FieldError(text: error)
        }
    }

    private var splitByBinding: Binding<String> {
        Binding(
            get: { split.splitBy },
            set: { onSplitBy($0) }
        )
    }

    private func valueBinding(_ field: SplitFieldView) -> Binding<String> {
        Binding(
            get: { field.value },
            set: { onValue(field.userId, $0) }
        )
    }
}
