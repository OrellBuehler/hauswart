import PhotosUI
import shared
import SwiftUI
import UniformTypeIdentifiers

/// What the receipt form holds besides the file, as Swift values the fields bind to.
struct ReceiptFields {
    var note = ""
    var bookId = ""
    var assetId = ""
    var kind = ""
    var vehicleId = ""
    var odometer = ""
    var fullTank = true
    var fuelDate = ""

    var kotlin: ReceiptForm {
        ReceiptForm(
            note: note,
            bookId: bookId,
            assetId: assetId,
            kind: kind,
            vehicleId: vehicleId,
            odometer: odometer,
            fullTank: fullTank,
            fuelDate: fuelDate
        )
    }
}

/// Takes a photo of a receipt (or picks a picture or PDF) and puts it in the queue. Presented as a sheet. From the fuel log
/// of a vehicle it starts as that vehicle's fuel receipt; with `startsWithCamera` the camera is open at once.
struct ReceiptSubmitScreen: View {
    private let vehicleId: String?
    @State private var startsWithCamera: Bool
    @StateObject private var model: Observed<ReceiptSubmitStore, ReceiptSubmitState>
    @Environment(\.dismiss) private var dismiss

    @State private var fields = ReceiptFields()
    @State private var choosingPhoto = false
    @State private var choosingFile = false
    @State private var takingPhoto = false
    @State private var photoItem: PhotosPickerItem? = nil

    init(vehicleId: String? = nil, startsWithCamera: Bool = false) {
        self.vehicleId = vehicleId
        _startsWithCamera = State(initialValue: startsWithCamera && UIImagePickerController.isSourceTypeAvailable(.camera))
        _model = StateObject(
            wrappedValue: Observed(ReceiptSubmitStore(app: AppEnv.app, fromVehicleId: vehicleId))
        )
    }

    var body: some View {
        let state = model.state
        NavigationStack {
            content(state)
                .navigationTitle(tr("receipts_submit"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if !showsForm(state) {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(tr("common_close")) { dismiss() }
                        }
                    }
                }
                .photosPicker(isPresented: $choosingPhoto, selection: $photoItem, matching: .images)
                .onChange(of: photoItem) { _, item in
                    guard let item else { return }
                    photoItem = nil
                    _ = item.loadTransferable(type: Data.self) { result in
                        DispatchQueue.main.async {
                            switch result {
                            case let .success(value):
                                if let data = value {
                                    usePhoto(data)
                                } else {
                                    model.store.rejectUnreadable()
                                }
                            case .failure:
                                model.store.rejectUnreadable()
                            }
                        }
                    }
                }
                .fileImporter(
                    isPresented: $choosingFile,
                    allowedContentTypes: [.pdf, .image],
                    allowsMultipleSelection: false
                ) { result in
                    switch result {
                    case let .success(urls):
                        if let url = urls.first { importFile(url) }
                    case .failure:
                        model.store.rejectUnreadable()
                    }
                }
                .fullScreenCover(isPresented: $takingPhoto) {
                    CameraPicker(
                        onImage: { data in
                            takingPhoto = false
                            model.store.pickFileEncoded(
                                name: PickedImages.photoName(),
                                mime: "image/jpeg",
                                base64: data.base64EncodedString()
                            )
                        },
                        onCancel: { takingPhoto = false }
                    )
                    .ignoresSafeArea()
                }
                .onAppear {
                    guard startsWithCamera else { return }
                    startsWithCamera = false
                    takingPhoto = true
                }
        }
    }

    @ViewBuilder
    private func content(_ state: ReceiptSubmitState) -> some View {
        if state.queued {
            if vehicleId == nil {
                QueuedNotice(
                    text: tr("m_outbox_queued_receipt"),
                    anotherLabel: tr("quick_receipt_another"),
                    onAnother: { another() },
                    onClose: { dismiss() }
                )
            } else {
                QueuedNotice(text: tr("m_outbox_queued_receipt"), onClose: { dismiss() })
            }
        } else if let error = state.loadError {
            ErrorView(error: error) { model.store.retry() }
        } else if state.loading {
            LoadingView()
        } else if state.createdId != nil || state.undone {
            sent(state)
        } else {
            form(state)
                .formToolbar(
                    saving: state.saving,
                    canSave: state.fileProblem == nil,
                    saveLabel: tr("quick_receipt_submit"),
                    draft: draft(state),
                    onCancel: { dismiss() },
                    onSave: { model.store.submit(form: fields.kotlin) }
                )
        }
    }

    private func draft(_ state: ReceiptSubmitState) -> AnyHashable {
        AnyHashable([
            fields.note,
            fields.bookId,
            fields.assetId,
            fields.vehicleId,
            fields.odometer,
            fields.fullTank ? "" : "partial",
            fields.fuelDate,
            state.fileName ?? "",
        ])
    }

    private func another() {
        fields.note = ""
        fields.odometer = ""
        fields.fullTank = true
        fields.fuelDate = ""
        model.store.reset()
    }

    /// The form itself is on screen (not a failed load, the sent notice or the queued one).
    private func showsForm(_ state: ReceiptSubmitState) -> Bool {
        !state.queued && state.loadError == nil && !state.loading && state.createdId == nil && !state.undone
    }

    private func sent(_ state: ReceiptSubmitState) -> some View {
        Form {
            Section {
                Text(state.undone ? tr("quick_receipt_undone_toast") : state.sentText)
                    .font(.headline)
                if let error = state.error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
            }
            Section {
                if !state.undone {
                    Button(tr("common_undo")) { model.store.undo() }
                }
                if vehicleId == nil {
                    Button(tr("quick_receipt_another")) { another() }
                } else {
                    Button(tr("fuel_receipt_back")) { dismiss() }
                }
            }
        }
    }

    private func form(_ state: ReceiptSubmitState) -> some View {
        let errors = state.fieldErrors
        let view = model.store.view(form: fields.kotlin)
        return Form {
            if let text = state.offlineText {
                Section {
                    OfflineNote(text: text)
                }
            }
            if !view.kinds.isEmpty {
                Section {
                    Picker(tr("quick_receipt_kind_label"), selection: kindBinding(view)) {
                        ForEach(view.kinds, id: \.value) { option in
                            Text(option.label).tag(option.value)
                        }
                    }
                    .pickerStyle(.segmented)
                    .disabled(state.saving)
                }
            }
            Section {
                Text(tr("quick_receipt_explainer"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Section {
                Menu {
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button {
                            takingPhoto = true
                        } label: {
                            Label(tr("quick_receipt_camera"), systemImage: "camera")
                        }
                    }
                    Button {
                        choosingPhoto = true
                    } label: {
                        Label(tr("m_attach_from_library"), systemImage: "photo.on.rectangle")
                    }
                    Button {
                        choosingFile = true
                    } label: {
                        Label(tr("attach_choose_file"), systemImage: "doc")
                    }
                } label: {
                    Label(state.fileName == nil ? tr("quick_receipt_file") : tr("m_receipts_replace"), systemImage: "camera.viewfinder")
                }
                .disabled(state.saving)
                if let name = state.fileName {
                    HStack {
                        Text(name)
                            .lineLimit(1)
                        Spacer()
                        if let size = state.fileSizeText {
                            Text(size)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Button(tr("quick_receipt_remove"), role: .destructive) { model.store.clearFile() }
                        .buttonStyle(.borderless)
                        .disabled(state.saving)
                } else {
                    Text(tr("m_receipts_file_none"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                FieldError(text: state.fileProblem)
                if let warning = state.fileWarning {
                    Text(warning)
                        .font(.footnote)
                        .foregroundStyle(.orange)
                }
                if state.fileProblem == nil {
                    FieldError(text: errors["file"])
                }
            }
            if view.fuel {
                fuelSection(state, view: view)
                MoreSections(filled: Int(view.moreFilled), invalid: view.moreInvalid) {
                    if !state.books.isEmpty {
                        Section {
                            bookEntry(state)
                        } footer: {
                            Text(tr("quick_receipt_book_hint"))
                        }
                    }
                    noteSection(state)
                }
            } else {
                noteSection(state)
                Section {
                    if !state.books.isEmpty {
                        bookEntry(state)
                    }
                    ChoiceEntry(
                        label: tr("cost_asset"),
                        selection: $fields.assetId,
                        options: state.assets.map { Choice(value: $0.value, label: $0.label) }
                    )
                    FieldError(text: errors["assetId"])
                } footer: {
                    if !state.books.isEmpty {
                        Text(tr("quick_receipt_book_hint"))
                    }
                }
            }
            if let error = state.error {
                Section {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                    if state.noAnswer {
                        Text(tr("quick_receipt_check_list"))
                            .font(.footnote)
                    }
                }
            }
        }
    }

    private func kindBinding(_ view: ReceiptFormView) -> Binding<String> {
        Binding(get: { view.kind }, set: { next in
            fields.kind = next
            model.store.kindChanged()
        })
    }

    private func fuelSection(_ state: ReceiptSubmitState, view: ReceiptFormView) -> some View {
        Section {
            ChoiceEntry(
                label: tr("asset_kind_vehicle"),
                selection: Binding(get: { view.vehicleId }, set: { fields.vehicleId = $0 }),
                options: view.vehicles.map { Choice(value: $0.value, label: $0.label) }
            )
            FieldError(text: state.fieldErrors["assetId"])
            TextEntry(
                label: view.odometerLabel,
                text: $fields.odometer,
                error: state.fieldErrors["odometer"],
                keyboard: .decimalPad
            )
            Text(view.odometerHint)
                .font(.footnote)
                .foregroundStyle(.secondary)
            ToggleEntry(label: view.fullTankLabel, isOn: $fields.fullTank, hint: view.fullTankHint)
            DateEntry(
                label: tr("fuel_date"),
                value: Binding(get: { view.fuelDate }, set: { fields.fuelDate = $0 }),
                error: state.fieldErrors["fuelDate"],
                clearable: false
            )
        }
    }

    private func noteSection(_ state: ReceiptSubmitState) -> some View {
        Section {
            TextEntry(label: tr("quick_receipt_note"), text: $fields.note, error: state.fieldErrors["note"], multiline: true)
        } footer: {
            Text(tr("quick_receipt_note_hint"))
        }
    }

    @ViewBuilder
    private func bookEntry(_ state: ReceiptSubmitState) -> some View {
        ChoiceEntry(
            label: tr("cost_book"),
            selection: $fields.bookId,
            options: state.books.map { Choice(value: $0.value, label: $0.label) }
        )
        FieldError(text: state.fieldErrors["bookId"])
    }

    private func usePhoto(_ data: Data) {
        guard let jpeg = PickedImages.jpeg(from: data) else {
            model.store.rejectUnreadable()
            return
        }
        model.store.pickFileEncoded(name: PickedImages.photoName(), mime: "image/jpeg", base64: jpeg.base64EncodedString())
    }

    private func importFile(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
        let name = url.lastPathComponent
        let values = try? url.resourceValues(forKeys: [.fileSizeKey])
        let size = Int64(values?.fileSize ?? 0)
        if model.store.rejectIfTooLarge(name: name, size: size) { return }
        guard let data = try? Data(contentsOf: url) else {
            model.store.rejectUnreadable()
            return
        }
        let ext = url.pathExtension.lowercased()
        if ext == "heic" || ext == "heif" {
            guard let jpeg = PickedImages.jpeg(from: data) else {
                model.store.rejectUnreadable()
                return
            }
            let base = url.deletingPathExtension().lastPathComponent
            model.store.pickFileEncoded(name: base + ".jpg", mime: "image/jpeg", base64: jpeg.base64EncodedString())
        } else {
            model.store.pickFileEncoded(name: name, mime: nil, base64: data.base64EncodedString())
        }
    }
}
