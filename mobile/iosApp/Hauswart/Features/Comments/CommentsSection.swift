import shared
import SwiftUI

/// The comments of one entity as a section of a `List` (or `Form`): the thread, edit and delete on
/// the person's own comments, and a field to write a new one.
///
///     CommentsSection(ownerType: "task", ownerId: task.id)
///
/// `ownerType` is the comments registry's entity type: task, defect, asset, room, part, contact,
/// service_log, asset_hint, doc_page, cost, insurance_policy or appointment. It loads and refreshes
/// itself and reports `comments` changes through the app.
struct CommentsSection: View {
    @StateObject private var model: Observed<CommentsStore, CommentsState>
    @State private var draft = ""
    @State private var editingId: String? = nil
    @State private var editDraft = ""
    @State private var deleteId: String? = nil
    @State private var confirmingDelete = false

    init(ownerType: String, ownerId: String) {
        _model = StateObject(wrappedValue: Observed(CommentsStore(
            app: AppEnv.app,
            ownerType: ownerType,
            ownerId: ownerId
        )))
    }

    var body: some View {
        let state = model.state
        Section {
            VStack(alignment: .leading, spacing: 16) {
                content(state)
            }
            .padding(.vertical, 4)
            .onChange(of: state.added) { _, _ in
                draft = ""
            }
            .onChange(of: state.edited) { _, _ in
                editingId = nil
            }
            .confirmDelete(
                tr("comments_delete_title"),
                message: tr("comments_delete_description"),
                isPresented: $confirmingDelete
            ) {
                if let id = deleteId { model.store.delete(id: id) }
            }
        } header: {
            Text(title(state))
        }
    }

    private func title(_ state: CommentsState) -> String {
        state.count > 0 ? tr("comments_title") + " · " + String(state.count) : tr("comments_title")
    }

    @ViewBuilder
    private func content(_ state: CommentsState) -> some View {
        if state.loading {
            ProgressView()
                .frame(maxWidth: .infinity)
        } else {
            OfflineNote(text: state.offlineText)
            if let error = state.error, state.rows.isEmpty {
                SectionErrorLine(error: error) { model.store.refresh() }
            } else if state.rows.isEmpty, state.waiting.isEmpty {
                Text(tr("comments_empty"))
                    .foregroundStyle(.secondary)
            }
            ForEach(state.rows, id: \.id) { row in
                commentView(row, state)
            }
            ForEach(state.waiting, id: \.row.id) { item in
                WaitingCommentView(
                    item: item,
                    onRetry: { model.store.retryWaiting(id: item.row.id) },
                    onDiscard: { model.store.discardWaiting(id: item.row.id) }
                )
            }
            ErrorBanner(error: state.actionError)
            if state.canCompose {
                composer(state)
            }
        }
    }

    private func commentView(_ row: CommentRow, _ state: CommentsState) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.author)
                        .font(.subheadline.weight(.semibold))
                    Text(row.edited ? row.whenText + " (" + tr("comments_edited") + ")" : row.whenText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                if editingId != row.id, row.canEdit {
                    Button {
                        editDraft = row.body
                        editingId = row.id
                        model.store.dismissEditError()
                    } label: {
                        Image(systemName: "pencil")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(tr("comments_edit"))
                }
                if editingId != row.id, row.canDelete {
                    Button {
                        deleteId = row.id
                        confirmingDelete = true
                    } label: {
                        Image(systemName: "trash")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(tr("comments_delete"))
                }
            }
            if row.deleted {
                Text(tr("comments_deleted"))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else if editingId == row.id {
                editor(row, state)
            } else {
                MarkdownText(row.body, style: .subheadline)
            }
        }
    }

    @ViewBuilder
    private func editor(_ row: CommentRow, _ state: CommentsState) -> some View {
        let saving = state.savingId == row.id
        VStack(alignment: .leading, spacing: 8) {
            TextField(tr("comments_edit_label"), text: $editDraft, axis: .vertical)
                .lineLimit(3 ... 10)
                .textFieldStyle(.roundedBorder)
                .disabled(saving)
            FieldError(text: state.editError?.message)
            HStack {
                Spacer()
                Button(tr("common_cancel")) {
                    editingId = nil
                    model.store.dismissEditError()
                }
                .buttonStyle(.bordered)
                .disabled(saving)
                Button(saving ? tr("common_saving") : tr("common_save")) {
                    model.store.edit(id: row.id, text: editDraft)
                }
                .buttonStyle(.borderedProminent)
                .disabled(saving || editDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
    }

    private func composer(_ state: CommentsState) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(tr("comments_composer_placeholder"), text: $draft, axis: .vertical)
                .lineLimit(2 ... 8)
                .textFieldStyle(.roundedBorder)
                .disabled(state.adding)
            FieldError(text: state.addError?.message)
            HStack {
                Spacer()
                Button(state.adding ? tr("comments_sending") : tr("comments_send")) {
                    model.store.add(text: draft)
                }
                .buttonStyle(.borderedProminent)
                .disabled(state.adding || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
    }
}

/// A comment that was written without the server and waits to be sent (or was refused): its text, where it stands, send
/// it again, discard it.
private struct WaitingCommentView: View {
    let item: CommentWaitingRow
    let onRetry: () -> Void
    let onDiscard: () -> Void
    @State private var confirmingDiscard = false

    var body: some View {
        let row = item.row
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Label(row.status, systemImage: row.rejected ? "exclamationmark.triangle" : "icloud.slash")
                    .font(.caption)
                    .foregroundStyle(row.rejected ? Tone.red : Color.secondary)
                Spacer(minLength: 0)
                if row.canRetry {
                    Button(action: onRetry) {
                        Image(systemName: "arrow.clockwise")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(tr("m_outbox_retry"))
                }
                if row.canDiscard {
                    Button {
                        confirmingDiscard = true
                    } label: {
                        Image(systemName: "trash")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(tr("m_outbox_discard"))
                }
            }
            MarkdownText(item.body, style: .subheadline)
        }
        .discardQuestion(
            isPresented: $confirmingDiscard,
            text: row.discardText.isEmpty ? tr("m_outbox_discard_text") : row.discardText,
            onDiscard: onDiscard
        )
    }
}
