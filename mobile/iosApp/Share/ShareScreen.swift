import shared
import SwiftUI

/// What was shared, where it goes, and a button to send it.
struct ShareScreen: View {
    @StateObject private var model: Observed<ShareSheetStore, ShareSheetState>
    private let onClose: () -> Void

    @State private var note = ""
    @State private var query = ""

    init(store: ShareSheetStore, onClose: @escaping () -> Void) {
        _model = StateObject(wrappedValue: Observed(store))
        self.onClose = onClose
    }

    var body: some View {
        let state = model.state
        NavigationStack {
            content(state)
                .navigationTitle(tr("m_share_title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr(state.doneText == nil ? "common_cancel" : "common_close"), action: onClose)
                    }
                    if state.signedIn, state.doneText == nil {
                        ToolbarItem(placement: .confirmationAction) {
                            if state.sending {
                                ProgressView()
                            } else {
                                Button(tr("m_share_send")) { model.store.send() }
                                    .disabled(!state.canSend)
                            }
                        }
                    }
                }
        }
        .environment(\.locale, AppLocale.current)
        .tint(Color("AccentColor"))
        .task(id: state.doneText) {
            // Everything is on the server: nothing to read here. What was kept stays until the person closes it.
            guard state.doneText != nil, !state.kept else { return }
            try? await _Concurrency.Task.sleep(for: .seconds(1.2))
            onClose()
        }
    }

    @ViewBuilder
    private func content(_ state: ShareSheetState) -> some View {
        if !state.signedIn {
            ContentUnavailableView(tr("m_share_sign_in"), systemImage: "person.crop.circle.badge.exclamationmark")
        } else if let done = state.doneText {
            ContentUnavailableView(done, systemImage: state.kept ? "clock.arrow.circlepath" : "checkmark.circle")
        } else {
            form(state)
        }
    }

    private func form(_ state: ShareSheetState) -> some View {
        Form {
            Section {
                ForEach(state.files, id: \.id) { file in
                    SharedFileRow(file: file)
                }
                if state.reading {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                }
            }
            if let error = state.error {
                Section {
                    Label(error, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(Tone.red)
                }
            }
            Section(tr("m_share_target")) {
                Picker(tr("m_share_target"), selection: target(state)) {
                    Text(tr("quick_receipt_file")).tag(ShareSheetStoreKt.SHARE_TO_RECEIPTS)
                    Text(tr("asset_kind_device")).tag(ShareSheetStoreKt.SHARE_TO_DEVICE)
                    Text(tr("category_defect")).tag(ShareSheetStoreKt.SHARE_TO_DEFECT)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            }
            if state.target == ShareSheetStoreKt.SHARE_TO_RECEIPTS {
                receipt(state)
            } else {
                places(state)
            }
        }
        .disabled(state.sending)
    }

    private func receipt(_ state: ShareSheetState) -> some View {
        Section {
            TextField(tr("quick_receipt_note"), text: $note, axis: .vertical)
                .lineLimit(2 ... 6)
                .onChange(of: note) { _, text in model.store.write(note: text) }
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text(tr("quick_receipt_note_hint"))
                if state.files.count > 1 { Text(tr("m_share_receipts_each")) }
            }
        }
    }

    private func places(_ state: ShareSheetState) -> some View {
        let device = state.target == ShareSheetStoreKt.SHARE_TO_DEVICE
        return Section {
            TextField(tr(device ? "m_share_search_device" : "defects_search_placeholder"), text: $query)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .onChange(of: query) { _, text in model.store.search(query: text) }
            ForEach(state.places, id: \.id) { place in
                Button {
                    model.store.pick(placeId: place.id)
                } label: {
                    PlaceRow(place: place, chosen: place.id == state.placeId)
                }
                .buttonStyle(.plain)
            }
            if state.places.isEmpty {
                if state.loadingPlaces {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                } else if state.error == nil {
                    Text(tr(device ? "m_share_no_device" : "m_share_no_defect"))
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private func target(_ state: ShareSheetState) -> Binding<String> {
        Binding(
            get: { state.target },
            set: { target in
                query = ""
                model.store.choose(target: target)
            }
        )
    }
}

private struct SharedFileRow: View {
    let file: ShareFileRow

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: file.pdf ? "doc.text" : "photo")
                .foregroundStyle(.secondary)
                .frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(file.name)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if let problem = file.problem {
                    Text(problem)
                        .font(.footnote)
                        .foregroundStyle(Tone.red)
                } else {
                    Text(file.sizeText)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct PlaceRow: View {
    let place: SharePlaceRow
    let chosen: Bool

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(place.title)
                if !place.detail.isEmpty {
                    Text(place.detail)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            if chosen {
                Image(systemName: "checkmark")
                    .fontWeight(.semibold)
                    .foregroundStyle(.tint)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}
