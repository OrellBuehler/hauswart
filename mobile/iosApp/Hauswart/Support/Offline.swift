import shared
import SwiftUI

/// "Offline. Stand: vor 2 Stunden" above what is the last answer the device kept; nothing without a text.
struct OfflineNote: View {
    let text: String?

    var body: some View {
        if let text {
            Label(text, systemImage: "wifi.slash")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }
}

/// What a section of a detail screen (comments, files, linked documents) says when its content could not be read: its
/// own line with "Erneut versuchen", muted while the reason is the missing connection and red for any other. It never
/// takes the screen down.
struct SectionErrorLine: View {
    let error: UiError
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if error.isNetwork {
                Label(error.message, systemImage: "wifi.slash")
                    .foregroundStyle(.secondary)
            } else {
                Text(error.message)
                    .foregroundStyle(Tone.red)
            }
            Button(tr("common_retry"), action: retry)
                .buttonStyle(.borderless)
        }
    }
}

/// What a form says once its entry was kept on the device instead of sent: the text, an optional second button and one
/// to close.
struct QueuedNotice: View {
    let text: String
    var anotherLabel: String?
    var onAnother: (() -> Void)?
    let onClose: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "icloud.slash")
                .font(.largeTitle)
                .foregroundStyle(.secondary)
            Text(text)
                .multilineTextAlignment(.center)
            if let anotherLabel, let onAnother {
                Button(anotherLabel, action: onAnother)
                    .buttonStyle(.bordered)
            }
            Button(tr("common_close"), action: onClose)
                .buttonStyle(.borderedProminent)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// What an action made without the server says about its thing: waiting to be sent, or refused (with the way to
/// "Noch nicht gesendet", where it can be sent again or discarded). Nothing without a text.
struct PendingHints: View {
    let waitingText: String?
    let refusedText: String?
    var font: Font = .subheadline
    /// Inside a row that is a link itself, the text is not one.
    var linked = true

    var body: some View {
        if let waitingText {
            Label(waitingText, systemImage: "icloud.slash")
                .font(font)
                .foregroundStyle(.secondary)
        }
        if let refusedText {
            if linked {
                NavigationLink(value: Route.outbox) {
                    refused(refusedText)
                }
            } else {
                refused(refusedText)
            }
        }
    }

    private func refused(_ text: String) -> some View {
        Label(text, systemImage: "exclamationmark.triangle")
            .font(font)
            .foregroundStyle(Tone.red)
    }
}

/// The list part of a screen with several kinds of waiting actions: the rows of a `PendingGroup`, sent or tried again from
/// there. Nothing while none waits. A discard asks first: the row only names the item in [discarding]; the dialog is attached
/// to the list that holds this section with `pendingDiscardDialog` (a dialog on a `Section` inside a `List` is unreliable).
struct PendingGroupSection: View {
    let group: PendingGroup
    @Binding var discarding: String?
    let onSendNow: () -> Void
    let onRetry: (String) -> Void

    var body: some View {
        if !group.rows.isEmpty {
            PendingRowsSection(
                rows: group.rows,
                note: nil,
                warning: nil,
                canSendNow: group.canSendNow,
                onSendNow: onSendNow,
                onEdit: { _ in },
                onRetry: onRetry,
                onDiscard: { id in discarding = id }
            )
        }
    }
}

extension View {
    /// The question "Verwerfen?" for the item named in [discarding] (see `PendingGroupSection`); attach it to the list.
    func pendingDiscardDialog(_ discarding: Binding<String?>, onDiscard: @escaping (String) -> Void) -> some View {
        confirmationDialog(
            tr("m_outbox_discard_title"),
            isPresented: Binding(get: { discarding.wrappedValue != nil }, set: { if !$0 { discarding.wrappedValue = nil } }),
            titleVisibility: .visible
        ) {
            Button(tr("m_outbox_discard"), role: .destructive) {
                if let id = discarding.wrappedValue { onDiscard(id) }
                discarding.wrappedValue = nil
            }
            Button(tr("common_cancel"), role: .cancel) { discarding.wrappedValue = nil }
        } message: {
            Text(tr("m_outbox_discard_text"))
        }
    }

    /// The same question for one waiting item, hung on its own row: the sections of a detail screen sit in the list of
    /// another screen and have none to hang `pendingDiscardDialog` on. [text] says what is lost.
    func discardQuestion(isPresented: Binding<Bool>, text: String, onDiscard: @escaping () -> Void) -> some View {
        confirmationDialog(tr("m_outbox_discard_title"), isPresented: isPresented, titleVisibility: .visible) {
            Button(tr("m_outbox_discard"), role: .destructive, action: onDiscard)
            Button(tr("common_cancel"), role: .cancel) {}
        } message: {
            Text(text)
        }
    }
}
