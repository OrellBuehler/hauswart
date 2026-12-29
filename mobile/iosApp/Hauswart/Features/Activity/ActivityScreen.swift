import shared
import SwiftUI

/// Who added, changed or deleted what; with an entity the history of one record.
struct ActivityScreen: View {
    @StateObject private var model: Observed<ActivityStore, ActivityState>
    @State private var query = ""
    @State private var filtersOpen = false

    init(entityType: String?, entityId: String?) {
        _model = StateObject(wrappedValue: Observed(ActivityStore(
            app: AppEnv.app,
            entityType: entityType ?? "",
            entityId: entityId ?? ""
        )))
    }

    var body: some View {
        let state = model.state
        list(state)
            .navigationTitle(tr("nav_activity"))
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: tr("activity_search_placeholder"))
            .onChange(of: query) { _, value in
                model.store.search(query: value)
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    FilterButton(count: state.filter.count) { filtersOpen.toggle() }
                }
            }
    }

    private func list(_ state: ActivityState) -> some View {
        List {
            if let text = state.offlineText {
                Section {
                    OfflineNote(text: text)
                }
            }
            if let error = state.actionError ?? (state.days.isEmpty ? nil : state.error) {
                Section {
                    ErrorBanner(error: error)
                }
            }
            if filtersOpen || state.filtered {
                filterSection(state)
            }
            placeholder(state)
            ForEach(state.days, id: \.date) { day in
                Section(day.title) {
                    ForEach(day.rows, id: \.id) { row in
                        ActivityEntryItem(row: row, store: model.store)
                    }
                }
            }
            if state.hasMore {
                Section {
                    Button(tr("common_load_more")) { model.store.loadMore() }
                        .buttonStyle(.borderless)
                        .disabled(state.loadingMore)
                }
            }
        }
        .pullToRefresh { model.store.refresh() }
    }

    /// What stands in for the entries while there are none.
    @ViewBuilder
    private func placeholder(_ state: ActivityState) -> some View {
        if state.loading {
            LoadingView()
                .frame(height: 120)
        } else if state.days.isEmpty {
            if let error = state.error {
                ErrorView(error: error) { model.store.refresh() }
            } else {
                EmptyStateView(
                    title: state.filtered ? tr("activity_empty_filtered_title") : tr("activity_empty_title"),
                    message: state.filtered ? tr("activity_empty_filtered_body") : tr("activity_empty_body"),
                    systemImage: "clock.arrow.circlepath"
                )
            }
        }
    }

    private func filterSection(_ state: ActivityState) -> some View {
        Section {
            if !state.recordText.isEmpty {
                Button {
                    model.store.clearRecord()
                } label: {
                    HStack {
                        Text(state.recordText)
                            .foregroundStyle(Color.primary)
                        Spacer()
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(Color.secondary)
                            .accessibilityHidden(true)
                    }
                }
                .accessibilityHint(tr("activity_of_clear"))
            }
            if filtersOpen {
                choices(state)
                DateEntry(
                    label: tr("activity_filter_from"),
                    value: Binding(get: { model.state.filter.from }, set: { model.store.setFrom(value: $0) })
                )
                DateEntry(
                    label: tr("activity_filter_to"),
                    value: Binding(get: { model.state.filter.to }, set: { model.store.setTo(value: $0) })
                )
            }
            if state.filter.count > 0 || !state.query.isEmpty {
                Button(tr("activity_filter_reset")) {
                    query = ""
                    model.store.resetFilters()
                }
            }
        }
    }

    @ViewBuilder
    private func choices(_ state: ActivityState) -> some View {
        ChoiceEntry(
            label: tr("activity_filter_person"),
            selection: Binding(get: { model.state.filter.person }, set: { model.store.setPerson(value: $0) }),
            options: taskChoices(state.people)
        )
        ChoiceEntry(
            label: tr("activity_filter_area"),
            selection: Binding(get: { model.state.filter.area }, set: { model.store.setArea(value: $0) }),
            options: taskChoices(ActivityTextKt.activityAreaOptions())
        )
        ChoiceEntry(
            label: tr("activity_filter_action"),
            selection: Binding(get: { model.state.filter.action }, set: { model.store.setAction(value: $0) }),
            options: taskChoices(ActivityTextKt.activityActionOptions())
        )
        ChoiceEntry(
            label: tr("activity_filter_source"),
            selection: Binding(get: { model.state.filter.source }, set: { model.store.setSource(value: $0) }),
            options: taskChoices(ActivityTextKt.activitySourceOptions())
        )
    }
}

/// One action; `nested` is another record of an action that is shown above it.
private struct ActivityEntryItem: View {
    let row: ActivityRow
    let store: ActivityStore
    var nested = false
    @Environment(\.pushRoute) private var pushRoute

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol)
                .font(nested ? .caption2 : .footnote)
                .foregroundStyle(tint)
                .frame(width: nested ? 24 : 32, height: nested ? 24 : 32)
                .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 8))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                header
                ForEach(Array(row.changes.enumerated()), id: \.offset) { _, change in
                    ActivityChangeLine(change: change, crossed: row.crossed)
                }
                if row.cut {
                    action(tr("activity_full_text")) { store.showWhole(id: row.id) }
                }
                if let label = row.detailsLabel {
                    action(label, open: row.detailsOpen) { store.toggleDetails(id: row.id) }
                }
                if let label = row.relatedLabel {
                    action(label, open: row.relatedOpen) { store.toggleRelated(id: row.id) }
                }
                ForEach(row.related, id: \.id) { other in
                    ActivityEntryItem(row: other, store: store, nested: true)
                }
                if row.relatedMore {
                    action(tr("common_load_more")) { store.loadRelated(id: row.id) }
                }
            }
        }
        .padding(.vertical, nested ? 4 : 2)
    }

    /// A button, not a `NavigationLink`: the row has more to tap than the entry itself.
    @ViewBuilder
    private var header: some View {
        if let open = opener {
            Button(action: open) { title }
                .buttonStyle(.plain)
        } else {
            title
        }
    }

    private var title: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(row.title)
                    .font(.subheadline.weight(.semibold))
                Spacer(minLength: 8)
                Text(row.time)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text(row.meta)
                .font(.caption)
                .foregroundStyle(.secondary)
            if let text = row.onlyYou {
                HStack(spacing: 4) {
                    Image(systemName: "lock")
                        .accessibilityHidden(true)
                    Text(text)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }

    /// Opens the record; nil when it is gone or has no screen.
    private var opener: (() -> Void)? {
        guard let link = row.link, let route = Route.from(link: link), let push = pushRoute else { return nil }
        return { push(route) }
    }

    /// A quiet button in the line of an entry; `open` adds the arrow of something that unfolds.
    private func action(_ label: String, open: Bool? = nil, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            HStack(spacing: 4) {
                Text(label)
                if let open {
                    Image(systemName: open ? "chevron.up" : "chevron.down")
                        .imageScale(.small)
                        .accessibilityHidden(true)
                }
            }
            .font(.footnote)
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .disabled(row.busy)
    }

    private var symbol: String {
        switch row.action {
        case "created": return "plus"
        case "archived": return "archivebox"
        case "restored": return "tray.and.arrow.up"
        case "undone": return "arrow.uturn.backward"
        case "deleted": return "trash"
        default: return "pencil"
        }
    }

    private var tint: Color {
        switch row.action {
        case "created": return Tone.green
        case "deleted": return Tone.red
        default: return Color.secondary
        }
    }
}

/// One field: what it held, crossed out, and what it holds now.
private struct ActivityChangeLine: View {
    let change: ActivityChangeView
    let crossed: Bool

    var body: some View {
        content
            .font(.subheadline)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(change.spoken)
    }

    @ViewBuilder
    private var content: some View {
        if change.block {
            VStack(alignment: .leading, spacing: 4) {
                Text(change.field)
                    .foregroundStyle(.secondary)
                if !change.before.isEmpty {
                    textBlock(change.before, line: Tone.red)
                        .foregroundStyle(.secondary)
                }
                if !change.after.isEmpty {
                    textBlock(change.after, line: Tone.green)
                }
            }
        } else {
            line
        }
    }

    private var line: Text {
        let field = Text(change.field + ": ").foregroundColor(.secondary)
        if change.before.isEmpty {
            return field + Text(change.after)
        }
        let before = crossed
            ? Text(change.before).strikethrough().foregroundColor(.secondary)
            : Text(change.before)
        if change.after.isEmpty {
            return field + before
        }
        return field + before + Text(verbatim: " → ").foregroundColor(.secondary) + Text(change.after)
    }

    private func textBlock(_ text: String, line: Color) -> some View {
        HStack(alignment: .top, spacing: 8) {
            RoundedRectangle(cornerRadius: 1)
                .fill(line.opacity(0.5))
                .frame(width: 2)
            Text(text)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
