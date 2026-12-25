import shared
import SwiftUI

/// The costs tab: the entries of the book on screen, the year's totals and where the person stands.
///
/// With `reviewAll` it lists only the entries that wait for a review, of every book and year (the home screen's card
/// opens it), as a screen pushed on a stack.
struct CostsScreen: View {
    private let reviewAll: Bool
    @StateObject private var model: Observed<CostsListStore, CostsListState>
    @State private var query = ""
    @State private var quick = false
    @State private var creating = false
    @State private var filtersOpen = false
    @State private var moving = false
    @State private var pick: MovePick? = nil
    @State private var editingPending = false
    @State private var pendingId = ""
    @State private var confirmingDiscard = false

    init(reviewAll: Bool = false) {
        self.reviewAll = reviewAll
        _model = StateObject(wrappedValue: Observed(CostsListStore(app: AppEnv.app, reviewAll: reviewAll)))
    }

    var body: some View {
        let state = model.state
        let bookArg = CostsSupportKt.bookArgOf(bookId: state.bookId)
        content(state)
            .navigationTitle(reviewAll ? tr("dashboard_review_title") : tr("nav_costs"))
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: tr("costs_search_placeholder"))
            .onChange(of: query) { _, value in
                model.store.search(query: value)
            }
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if state.selecting {
                        Button(tr("costs_select_done")) { model.store.stopSelecting() }
                    } else {
                        filterButton(state)
                        if reviewAll {
                            if state.shown > 0 {
                                Button {
                                    model.store.startSelecting()
                                } label: {
                                    Label(tr("costs_select_entries"), systemImage: "checklist")
                                }
                            }
                        } else {
                            CostsMoreMenu(
                                bookArg: bookArg,
                                year: Int(state.year),
                                onSelect: state.shown > 0 ? { model.store.startSelecting() } : nil
                            )
                            // The quick entry knows household members only; an entry for a group book is made in the
                            // full form.
                            Button {
                                if state.groupBook {
                                    creating = true
                                } else {
                                    quick = true
                                }
                            } label: {
                                Label(tr("cost_new"), systemImage: "plus")
                            }
                        }
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    if let text = state.notice {
                        KnowledgeNoticeBar(text: text) { model.store.consumeNotice() }
                    }
                    if state.selecting {
                        selectionBar(state)
                    }
                }
            }
            .sheet(isPresented: $quick) {
                QuickEntryScreen(bookArg: bookArg)
            }
            .sheet(isPresented: $creating) {
                CostEditScreen(id: nil, bookArg: bookArg, assetId: nil)
            }
            .sheet(isPresented: $editingPending) {
                CostEditScreen(id: nil, bookArg: nil, assetId: nil, outboxId: pendingId)
            }
            .confirmationDialog(tr("m_outbox_discard_title"), isPresented: $confirmingDiscard, titleVisibility: .visible) {
                Button(tr("m_outbox_discard"), role: .destructive) {
                    model.store.discardPending(id: pendingId)
                }
                Button(tr("common_cancel"), role: .cancel) {}
            } message: {
                Text(tr("m_outbox_discard_text"))
            }
            .sheet(isPresented: $moving) {
                if let pick {
                    MoveCostsSheet(pick: pick) { text in
                        model.store.stopSelecting()
                        model.store.announce(text: text)
                    }
                }
            }
    }

    /// Opens the filters; it is filled while some are set, and VoiceOver reads how many.
    private func filterButton(_ state: CostsListState) -> some View {
        Button {
            filtersOpen.toggle()
        } label: {
            Label(
                tr("tasks_filters"),
                systemImage: state.filterChips.isEmpty
                    ? "line.3.horizontal.decrease.circle"
                    : "line.3.horizontal.decrease.circle.fill"
            )
        }
        .accessibilityValue(state.filterCountText)
    }

    private func selectionBar(_ state: CostsListState) -> some View {
        VStack(spacing: 8) {
            if let note = state.selectionNote {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            HStack {
                Text(state.selectionText)
                Spacer()
                Button(state.allSelected ? tr("costs_select_none") : tr("costs_select_all")) {
                    model.store.toggleSelectAll()
                }
            }
            Button {
                pick = model.store.movePick()
                moving = true
            } label: {
                Text(tr("costs_move"))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(state.selectedCount == 0)
        }
        .padding(12)
        .background(.regularMaterial)
    }

    @ViewBuilder
    private func content(_ state: CostsListState) -> some View {
        if state.loading {
            LoadingView()
        } else if let error = state.error, !state.ready {
            ErrorView(error: error) { model.store.refresh() }
        } else {
            list(state)
        }
    }

    private func list(_ state: CostsListState) -> some View {
        List {
            if let text = state.offlineText {
                Section {
                    OfflineNote(text: text)
                }
            }
            if !state.pending.isEmpty || state.pendingWarning != nil {
                PendingRowsSection(
                    rows: state.pending,
                    note: state.pendingNote,
                    warning: state.pendingWarning,
                    canSendNow: state.canSendNow,
                    onSendNow: { model.store.sendPending() },
                    onEdit: { id in
                        pendingId = id
                        editingPending = true
                    },
                    onRetry: { id in model.store.retryPending(id: id) },
                    onDiscard: { id in
                        pendingId = id
                        confirmingDiscard = true
                    }
                )
            }
            if state.showSwitcher && !reviewAll {
                Section {
                    BookChips(options: bookChoices(state.books), selected: state.bookId) { id in
                        model.store.selectBook(bookId: id)
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            if let summary = state.summary {
                Section {
                    yearRow(summary)
                    NavigationLink(value: Route.costsBalances(CostsSupportKt.bookArgOf(bookId: state.bookId))) {
                        HStack {
                            Text(tr("balances_teaser_title"))
                                .font(.subheadline.weight(.medium))
                            Spacer()
                            ToneLabel(text: state.balanceLine.text, tone: state.balanceLine.tone, font: .subheadline.weight(.semibold))
                                .multilineTextAlignment(.trailing)
                        }
                    }
                }
            }
            if filtersOpen {
                Section(tr("tasks_filters")) {
                    filters(state)
                }
            } else if !state.filterChips.isEmpty {
                Section {
                    filterChips(state)
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            if state.total == 0 && reviewAll {
                Section {
                    EmptyStateView(
                        title: tr("costs_empty_review_title"),
                        message: tr("costs_empty_review_body"),
                        systemImage: "eye"
                    )
                }
            } else if state.total == 0 {
                Section {
                    EmptyStateView(
                        title: tr("costs_empty_title", ["year": state.yearLabel]),
                        message: tr("costs_empty_body"),
                        systemImage: "banknote"
                    )
                }
            } else if state.shown == 0 {
                Section {
                    EmptyStateView(
                        title: tr("costs_empty_filtered_title"),
                        message: tr("costs_empty_filtered_body"),
                        systemImage: "magnifyingglass"
                    )
                }
            } else if state.filtered || reviewAll {
                // Without a filter the year's count above says the same.
                Section {
                    Text(state.countText)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .listRowBackground(Color.clear)
            }
            ForEach(state.groups, id: \.key) { group in
                Section {
                    ForEach(group.rows, id: \.id) { row in
                        if state.selecting {
                            Button {
                                model.store.toggleSelected(id: row.id)
                            } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: row.selected ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(row.selected ? Color.accentColor : Color.secondary)
                                    CostRowLine(row: row)
                                }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(tr("costs_select_row", ["title": row.title]))
                        } else {
                            NavigationLink(value: Route.cost(row.id)) {
                                CostRowLine(row: row)
                            }
                        }
                    }
                } header: {
                    HStack {
                        Text(group.title)
                        Spacer()
                        Text(group.total)
                    }
                }
            }
        }
        .listSectionSpacing(.compact)
        .pullToRefresh { model.store.refresh() }
    }

    @ViewBuilder
    private func filters(_ state: CostsListState) -> some View {
        if !reviewAll && (state.reviewCount > 0 || state.reviewOnly) {
            Toggle(state.reviewLabel, isOn: reviewBinding)
        }
        Picker(tr("costs_filter_category"), selection: categoryBinding) {
            Text(tr("costs_filter_all")).tag("")
            ForEach(state.categories, id: \.value) { option in
                Text(option.label).tag(option.value)
            }
        }
        Picker(tr("costs_filter_paid_by"), selection: payerBinding) {
            Text(tr("costs_filter_all")).tag("")
            ForEach(state.payers, id: \.value) { option in
                Text(option.label).tag(option.value)
            }
        }
        if state.filtered {
            Button(tr("tasks_filter_reset")) {
                query = ""
                model.store.resetFilters()
            }
        }
    }

    /// The filters that are set, each taken off with a tap, while the section that sets them is closed.
    private func filterChips(_ state: CostsListState) -> some View {
        FlowLayout(spacing: 8) {
            ForEach(state.filterChips, id: \.key) { chip in
                Button {
                    model.store.clearFilter(key: chip.key)
                } label: {
                    HStack(spacing: 6) {
                        Text(chip.text)
                            .lineLimit(1)
                        Image(systemName: "xmark")
                            .font(.caption2.weight(.semibold))
                    }
                    .font(.subheadline)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.secondary.opacity(0.15), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tr("costs_filter_remove", ["filter": chip.text]))
            }
        }
        .padding(.horizontal, 16)
    }

    /// The year with its total between the arrows to the years beside it.
    private func yearRow(_ summary: CostSummaryView) -> some View {
        VStack(spacing: 4) {
            HStack {
                Button {
                    model.store.previousYear()
                } label: {
                    Image(systemName: "chevron.left")
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(tr("costs_year_prev"))
                VStack(spacing: 2) {
                    Text(summary.title + " · " + summary.count)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Text(summary.total)
                        .font(.title2.weight(.semibold))
                    if let equity = summary.equity {
                        Text(tr("costs_equity_label") + ": " + equity)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                Button {
                    model.store.nextYear()
                } label: {
                    Image(systemName: "chevron.right")
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(tr("costs_year_next"))
            }
            if let other = summary.otherCurrency {
                Text(other)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var reviewBinding: Binding<Bool> {
        Binding(
            get: { model.state.reviewOnly },
            set: { model.store.setReviewOnly(value: $0) }
        )
    }

    private var categoryBinding: Binding<String> {
        Binding(
            get: { model.state.category },
            set: { model.store.setCategory(category: $0) }
        )
    }

    private var payerBinding: Binding<String> {
        Binding(
            get: { model.state.paidBy },
            set: { model.store.setPaidBy(userId: $0) }
        )
    }
}
