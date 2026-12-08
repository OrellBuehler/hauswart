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
