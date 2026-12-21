import shared
import SwiftUI

/// Everything that was made without the server and waits to be sent: entries, receipts and changes.
struct PendingScreen: View {
    @StateObject private var model = Observed(PendingStore(app: AppEnv.app))
    @State private var editingPending = false
    @State private var pendingId = ""
    @State private var confirmingDiscard = false
    @State private var discardText = ""

    var body: some View {
        let state = model.state
        content(state)
            .navigationTitle(tr("m_outbox_title"))
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) {
                if let text = state.notice {
                    KnowledgeNoticeBar(text: text) { model.store.consumeNotice() }
                }
            }
            .sheet(isPresented: $editingPending) {
                CostEditScreen(id: nil, bookArg: nil, assetId: nil, outboxId: pendingId)
            }
            .confirmationDialog(tr("m_outbox_discard_title"), isPresented: $confirmingDiscard, titleVisibility: .visible) {
                Button(tr("m_outbox_discard"), role: .destructive) {
                    model.store.discard(id: pendingId)
                }
                Button(tr("common_cancel"), role: .cancel) {}
            } message: {
                Text(discardText)
            }
    }

    @ViewBuilder
    private func content(_ state: PendingState) -> some View {
        if state.loading {
            LoadingView()
        } else if state.rows.isEmpty && state.warning == nil {
            EmptyStateView(title: tr("m_outbox_title"), message: tr("m_outbox_empty"), systemImage: "checkmark.icloud")
        } else {
            List {
                PendingRowsSection(
                    rows: state.rows,
                    note: state.note,
                    warning: state.warning,
                    canSendNow: state.canSendNow,
                    onSendNow: { model.store.sendNow() },
                    onEdit: { id in
                        pendingId = id
                        editingPending = true
                    },
                    onRetry: { id in model.store.retry(id: id) },
                    onDiscard: { id in
                        pendingId = id
                        discardText = state.rows.first(where: { $0.id == id })?.discardText ?? tr("m_outbox_discard_text")
                        confirmingDiscard = true
                    }
                )
            }
            .pullToRefresh { model.store.sendNow() }
        }
    }
}
