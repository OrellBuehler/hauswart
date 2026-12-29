import shared
import SwiftUI

/// With `startsScanning` the scanner is open at once.
struct SearchScreen: View {
    var startsScanning = false
    @StateObject private var model = Observed(SearchStore(app: AppEnv.app))
    @State private var query = ""
    @Environment(\.pushRoute) private var pushRoute

    var body: some View {
        let state = model.state
        content(state)
            .navigationTitle(tr("search_page_title"))
            .navigationBarTitleDisplayMode(.inline)
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: tr("search_placeholder")
            )
            .onChange(of: query) { _, value in
                model.store.setQuery(query: value)
            }
            .onSubmit(of: .search) {
                model.store.remember()
            }
            .onChange(of: state.scans) { _, _ in
                query = model.state.query
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    ScanButton(texts: true, startsOpen: startsScanning) { item in
                        model.store.scanned(value: item.value, isCode: item.isCode)
                    }
                }
            }
    }

    @ViewBuilder
    private func content(_ state: SearchState) -> some View {
        if state.idle, !state.recent.isEmpty {
            recentList(state.recent)
        } else if state.idle {
            EmptyStateView(
                title: tr("search_page_idle_title"),
                message: tr("search_idle"),
                systemImage: "magnifyingglass"
            )
        } else if state.needsConnection {
            EmptyStateView(
                title: tr("m_search_needs_connection_title"),
                message: tr("m_search_needs_connection_body"),
                systemImage: "icloud.slash"
            )
        } else if let error = state.error {
            ErrorView(error: error) { model.store.retry() }
        } else if state.loading, state.groups.isEmpty {
            LoadingView()
        } else if state.empty {
            EmptyStateView(
                title: tr("search_page_empty_title"),
                message: emptyText(state),
                systemImage: "magnifyingglass"
            )
        } else {
            List {
                if let text = state.offlineText {
                    Section {
                        OfflineNote(text: text)
                    }
                }
                if !state.filters.isEmpty {
                    Section {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(state.filters, id: \.type) { filter in
                                    Toggle(filter.title + " " + String(filter.count), isOn: filterBinding(filter.type))
                                        .toggleStyle(.button)
                                }
                            }
                        }
                    }
                }
                Section {
                    Text(tr(
                        "search_result_count",
                        ["count": String(state.shown), "q": query.trimmingCharacters(in: .whitespaces)]
                    ))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
                ForEach(state.groups, id: \.type) { group in
                    Section(group.title) {
                        ForEach(group.hits, id: \.key) { hit in
                            hitRow(hit)
                        }
                    }
                }
            }
        }
    }

    private func recentList(_ recent: [String]) -> some View {
        List {
            Section {
                ForEach(recent, id: \.self) { text in
                    Button {
                        query = text
                    } label: {
                        Label(text, systemImage: "clock.arrow.circlepath")
                            .foregroundStyle(Color.primary)
                            .lineLimit(1)
                    }
                }
            } header: {
                HStack {
                    Text(tr("m_search_recent"))
                    Spacer()
                    Button(tr("m_search_recent_clear")) { model.store.clearRecent() }
                        .font(.footnote)
                        .textCase(nil)
                }
            }
        }
    }

    private func emptyText(_ state: SearchState) -> String {
        let text = tr("search_empty", ["q": query.trimmingCharacters(in: .whitespaces)])
        guard let offline = state.offlineText else { return text }
        return text + "\n\n" + offline
    }

    /// A button, not a `NavigationLink` with a gesture that remembers the search: in a list that gesture takes the tap
    /// away from the link.
    @ViewBuilder
    private func hitRow(_ hit: SearchHitRow) -> some View {
        if let link = hit.link, let route = Route.from(link: link), let push = pushRoute {
            Button {
                model.store.remember()
                push(route)
            } label: {
                HStack(spacing: 12) {
                    HitView(hit: hit)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Color(uiColor: .tertiaryLabel))
                        .accessibilityHidden(true)
                }
            }
        } else {
            HitView(hit: hit)
        }
    }

    private func filterBinding(_ type: String) -> Binding<Bool> {
        Binding(
            get: { model.state.type == type },
            set: { _ in model.store.setType(type: type) }
        )
    }
}

private struct HitView: View {
    let hit: SearchHitRow

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(hit.title)
                .foregroundStyle(Color.primary)
                .multilineTextAlignment(.leading)
                .lineLimit(2)
            if !hit.snippet.isEmpty {
                Text(hit.snippet)
                    .font(.footnote)
                    .foregroundStyle(Color.secondary)
                    .multilineTextAlignment(.leading)
                    .lineLimit(2)
            }
        }
    }
}
