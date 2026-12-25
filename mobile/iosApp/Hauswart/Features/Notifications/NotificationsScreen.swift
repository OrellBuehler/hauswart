import shared
import SwiftUI

struct NotificationsScreen: View {
    @StateObject private var model = Observed(NotificationsStore(app: AppEnv.app))
    @Environment(\.pushRoute) private var pushRoute

    var body: some View {
        let state = model.state
        content(state)
            .navigationTitle(tr("notifications_title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        model.store.markAllRead()
                    } label: {
                        Label(tr("notifications_mark_all"), systemImage: "checkmark.circle")
                    }
                    .disabled(state.unreadCount == 0 || state.markingAll)
                }
            }
    }

    private func content(_ state: NotificationsState) -> some View {
        List {
            if let text = state.offlineText {
                Section {
                    OfflineNote(text: text)
                }
            }
            Section {
                Picker(tr("notifications_filter"), selection: filterBinding) {
                    Text(tr("notifications_filter_all")).tag(false)
                    Text(tr("notifications_filter_unread")).tag(true)
                }
                .pickerStyle(.segmented)
            }
            if state.loading {
                LoadingView()
                    .frame(height: 120)
            } else if let error = state.error, state.rows.isEmpty {
                ErrorView(error: error) { model.store.refresh() }
            } else if state.rows.isEmpty {
                EmptyStateView(
                    title: state.onlyUnread ? tr("notifications_empty_unread_title") : tr("notifications_empty_title"),
                    message: state.onlyUnread ? tr("notifications_empty_unread_body") : tr("notifications_empty_body"),
                    systemImage: "bell"
                )
            } else {
                Section {
                    ForEach(state.rows, id: \.id) { row in
                        rowView(row)
                    }
                    if state.hasMore {
                        Button(tr("common_load_more")) { model.store.loadMore() }
                            .buttonStyle(.borderless)
                            .disabled(state.loadingMore)
                    }
                }
                if state.actionError != nil {
                    Section {
                        ErrorBanner(error: state.actionError)
                    }
                }
            }
        }
        .pullToRefresh { model.store.refresh() }
    }

    /// A button, not a `NavigationLink` with a gesture that marks it read: in a list that gesture takes the tap away
    /// from the link.
    private func rowView(_ row: NotificationRow) -> some View {
        let target = opener(row)
        return Button {
            model.store.markRead(id: row.id)
            target?()
        } label: {
            NotificationItemView(row: row, opens: target != nil)
        }
    }

    /// Opens what the notification leads to; nil when it leads nowhere.
    private func opener(_ row: NotificationRow) -> (() -> Void)? {
        guard let link = row.link, let route = Route.from(link: link), let push = pushRoute else { return nil }
        return { push(route) }
    }

    private var filterBinding: Binding<Bool> {
        Binding(
            get: { model.state.onlyUnread },
            set: { model.store.setOnlyUnread(value: $0) }
        )
    }
}

private struct NotificationItemView: View {
    let row: NotificationRow
    let opens: Bool

    var body: some View {
        HStack(spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: symbol)
                    .foregroundStyle(tint)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.text)
                        .font(.subheadline.weight(row.unread ? .semibold : .regular))
                        .foregroundStyle(Color.primary)
                        .multilineTextAlignment(.leading)
                        .lineLimit(4)
                    Text(row.whenText)
                        .font(.caption)
                        .foregroundStyle(Color.secondary)
                }
            }
            Spacer(minLength: 0)
            if row.unread {
                Circle()
                    .fill(Color.accentColor)
                    .frame(width: 10, height: 10)
                    .accessibilityLabel(tr("notifications_unread"))
            }
            // Keeps its place on a row that leads nowhere, so the dots stay in one column.
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color(uiColor: .tertiaryLabel))
                .opacity(opens ? 1 : 0)
                .accessibilityHidden(true)
        }
    }

    private var symbol: String {
        switch row.kind {
        case "prep": "shippingbox"
        case "due_soon": "alarm"
        case "due": "bell.badge"
        case "overdue": "exclamationmark.triangle"
        case "digest": "list.bullet"
        case "comment": "bubble.left"
        case "hint": "lightbulb"
        case "receipt": "receipt"
        case "budget": "chart.pie"
        case "defect": "wrench.and.screwdriver"
        default: "info.circle"
        }
    }

    private var tint: Color {
        switch row.kind {
        case "overdue": .red
        case "due", "due_soon", "hint", "budget", "defect": .orange
        default: .secondary
        }
    }
}
