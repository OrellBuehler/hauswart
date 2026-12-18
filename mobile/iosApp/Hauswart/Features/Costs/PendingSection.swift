import shared
import SwiftUI

/// The entries and receipts made without the server that wait to be sent, at the top of the costs list: a note, a
/// "send now" button and a row each. A receipt cannot be changed, an entry opens its form (`onEdit`).
struct PendingSection: View {
    let state: CostsListState
    let store: CostsListStore
    let onEdit: (String) -> Void
    let onDiscard: (String) -> Void

    var body: some View {
        Section {
            if let warning = state.pendingWarning {
                Text(warning)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            if let note = state.pendingNote {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if state.canSendNow {
                Button(tr("m_outbox_send_now")) { store.sendPending() }
            }
            ForEach(state.pending, id: \.id) { row in
                PendingRowLine(
                    row: row,
                    onEdit: { onEdit(row.id) },
                    onRetry: { store.retryPending(id: row.id) },
                    onDiscard: { onDiscard(row.id) }
                )
            }
        } header: {
            Text(tr("m_outbox_title"))
        }
    }
}

/// One entry or receipt that is not sent yet: what it is, where it stands (waiting, on its way, refused and why) and a
/// menu.
struct PendingRowLine: View {
    let row: PendingRowView
    let onEdit: () -> Void
    let onRetry: () -> Void
    let onDiscard: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Button {
                if row.canEdit { onEdit() }
            } label: {
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.title)
                            .lineLimit(2)
                        if !row.meta.isEmpty {
                            Text(row.meta)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Text(row.status)
                            .font(.footnote)
                            .foregroundStyle(row.rejected ? Tone.red : Color.secondary)
                            .lineLimit(3)
                    }
                    Spacer(minLength: 8)
                    if !row.amount.isEmpty {
                        Text(row.amount)
                            .lineLimit(1)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if row.canEdit || row.canRetry || row.canDiscard {
                Menu {
                    if row.canEdit {
                        Button(tr("common_edit")) { onEdit() }
                    }
                    if row.canRetry {
                        Button(tr("m_outbox_retry")) { onRetry() }
                    }
                    if row.canDiscard {
                        Button(tr("m_outbox_discard"), role: .destructive) { onDiscard() }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .iconButtonTarget()
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(tr("m_outbox_actions"))
            }
        }
    }
}
