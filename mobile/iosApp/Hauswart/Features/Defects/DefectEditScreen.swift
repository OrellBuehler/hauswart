import PhotosUI
import shared
import SwiftUI

/// Records a defect (`id` nil) or edits one. A sheet, or with `embedded` a screen that is pushed. `onSaved` gets the
/// id.
struct DefectEditScreen: View {
    private let embedded: Bool
    private let onSaved: ((String) -> Void)?
    @StateObject private var model: Observed<DefectEditStore, DefectEditState>
    @Environment(\.dismiss) private var dismiss

    @State private var loaded = false
    @State private var title = ""
    @State private var details = ""
    @State private var severity = "medium"
    @State private var roomId = ""
    @State private var assetId = ""
    @State private var locationDetail = ""
    @State private var discoveredOn = ""
    @State private var contactId = ""
    @State private var deadlineMode = "none"
    @State private var deadlineDate = ""
    @State private var choosingPhoto = false
    @State private var takingPhoto = false
    @State private var photoItem: PhotosPickerItem? = nil
    @State private var photoNotice: String? = nil

    init(id: String?, assetId: String?, roomId: String?, embedded: Bool, onSaved: ((String) -> Void)?) {
        self.embedded = embedded
        self.onSaved = onSaved
        _model = StateObject(wrappedValue: Observed(DefectEditStore(
            app: AppEnv.app,
            id: id,
            assetId: assetId,
            roomId: roomId
        )))
    }

    var body: some View {
        if embedded {
            screen
        } else {
            NavigationStack {
                screen
            }
        }
    }

    private var screen: some View {
        let state = model.state
        return bar(content(state), state)
            .navigationTitle(state.isNew ? tr("defect_new") : tr("defect_edit_title", ["number": state.number]))
            .navigationBarTitleDisplayMode(.inline)
            .onAppear { fill(state.initial) }
            .onChange(of: state.initial) { _, initial in
                fill(initial)
            }
            .onChange(of: state.savedId) { _, savedId in
                if let savedId {
                    onSaved?(savedId)
                    dismiss()
                }
            }
    }

    /// Cancel and save; a pushed screen keeps its back button until something was typed.
    private func bar<V: View>(_ view: V, _ state: DefectEditState) -> some View {
        view.formToolbar(
            saving: state.saving,
            canSave: loaded && !state.queued,
            draft: loaded && !state.queued ? AnyHashable([AnyHashable(form), AnyHashable(state.photos.count)]) : nil,
            pushed: embedded,
            onCancel: {
                model.store.discardPhotos()
                dismiss()
            },
            onSave: { model.store.save(form: form) }
        )
    }

    @ViewBuilder
    private func content(_ state: DefectEditState) -> some View {
        if state.queued {
            QueuedNotice(text: tr("m_outbox_queued_change"), onClose: { dismiss() })
        } else if let error = state.loadError {
            ErrorView(error: error) { model.store.retry() }
        } else if !loaded {
            LoadingView()
        } else {
            Form {
                if let text = state.offlineText {
                    Section {
                        OfflineNote(text: text)
                    }
                }
                if state.error != nil {
                    Section {
                        ErrorBanner(error: state.error)
                    }
                }
                Section {
                    TextEntry(label: tr("defect_title"), text: $title, error: state.fieldErrors["title"])
                    TextEntry(
                        label: tr("defect_description"),
                        text: $details,
                        error: state.fieldErrors["descriptionMd"],
                        multiline: true
                    )
                    ChoiceEntry(
                        label: tr("defect_severity"),
                        selection: $severity,
                        options: defectChoices(state.severities)
                    )
                }
                Section(tr("defect_form_place")) {
                    ChoiceEntry(label: tr("defect_room"), selection: $roomId, options: defectChoices(state.rooms))
                    ChoiceEntry(
                        label: tr("defect_asset"),
                        selection: assetBinding,
                        options: defectChoices(state.assets)
                    )
                }
                if state.photosEnabled {
                    photosSection(state)
                }
                MoreSections(
                    filled: Int(state.moreFilled(form: form)),
                    summary: state.moreSummary(form: form),
                    invalid: state.moreHasError
                ) {
                    Section {
                        TextEntry(
                            label: tr("defect_location_detail"),
                            text: $locationDetail,
                            error: state.fieldErrors["locationDetail"]
                        )
                        DateEntry(
                            label: tr("defect_discovered_on"),
                            value: $discoveredOn,
                            error: state.fieldErrors["discoveredOn"],
                            clearable: false
                        )
                        ChoiceEntry(
                            label: tr("defect_responsible"),
                            selection: $contactId,
                            options: defectChoices(state.contacts)
                        )
                        if state.noContacts {
                            Text(tr("defect_responsible_empty"))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        ChoiceEntry(
                            label: tr("defect_deadline"),
                            selection: $deadlineMode,
                            options: defectChoices(state.deadlineModes)
                        )
                        if deadlineMode == DefectLogicKt.DEADLINE_MODE_MANUAL {
                            DateEntry(
                                label: tr("defect_deadline_date"),
                                value: $deadlineDate,
                                error: state.fieldErrors["deadlineDate"],
                                clearable: false
                            )
                        }
                        ForEach(model.store.deadlineHints(form: form), id: \.self) { hint in
                            Text(hint)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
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
                                useLibraryPhoto(data)
                            } else {
                                photoNotice = tr("m_attach_cannot_read")
                            }
                        case .failure:
                            photoNotice = tr("m_attach_cannot_read")
                        }
                    }
                }
            }
            .fullScreenCover(isPresented: $takingPhoto) {
                CameraPicker(
                    onImage: { data in
                        takingPhoto = false
                        addPhoto(PickedImages.photoName(), data)
                    },
                    onCancel: { takingPhoto = false }
                )
                .ignoresSafeArea()
            }
        }
    }

    /// The photos of a new defect: sent with it, also later when there is no connection right now.
    private func photosSection(_ state: DefectEditState) -> some View {
        Section {
            ForEach(Array(state.photos.enumerated()), id: \.offset) { index, photo in
                HStack(spacing: 12) {
                    Image(systemName: "photo")
                        .foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(photo.name)
                            .lineLimit(1)
                        Text(ByteCountFormatter.string(fromByteCount: photo.size, countStyle: .file))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    Button {
                        photoNotice = nil
                        model.store.removePhoto(index: Int32(index))
                    } label: {
                        Image(systemName: "trash")
                            .iconButtonTarget()
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(tr("m_defect_photos_remove"))
                }
            }
            Menu {
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button {
                        takingPhoto = true
                    } label: {
                        Label(tr("attach_take_photo"), systemImage: "camera")
                    }
                }
                Button {
                    choosingPhoto = true
                } label: {
                    Label(tr("m_attach_from_library"), systemImage: "photo.on.rectangle")
                }
            } label: {
                Label(tr("m_defect_photos_add"), systemImage: "camera")
            }
            FieldError(text: state.photoError)
            FieldError(text: photoNotice)
            Text(tr("m_defect_photos_hint"))
                .font(.footnote)
                .foregroundStyle(.secondary)
        } header: {
            Text(tr("m_defect_photos_title"))
        }
    }

    private func useLibraryPhoto(_ data: Data) {
        addPhoto(PickedImages.photoName(), data)
    }

    /// The picture is shrunk and written to a draft file of the store; only its path crosses into the store, which keeps
    /// the name, type and size. The file goes with the form's cancel or the photo's removal, or moves into the outbox with save.
    private func addPhoto(_ name: String, _ data: Data) {
        photoNotice = nil
        guard let jpeg = PickedImages.downscaledJPEG(from: data),
              let path = model.store.draftPhotoPath(name: name)
        else {
            photoNotice = tr("m_attach_cannot_read")
            return
        }
        do {
            try jpeg.write(to: URL(fileURLWithPath: path), options: .atomic)
        } catch {
            model.store.discardPhoto(path: path)
            photoNotice = tr("m_attach_cannot_read")
            return
        }
        model.store.adoptPhoto(path: path)
    }

    private var assetBinding: Binding<String> {
        Binding(
            get: { assetId },
            set: { value in
                let next = model.store.withAsset(form: form, assetId: value)
                assetId = next.assetId
                roomId = next.roomId
            }
        )
    }

    private var form: DefectForm {
        DefectForm(
            title: title,
            details: details,
            severity: severity,
            roomId: roomId,
            assetId: assetId,
            locationDetail: locationDetail,
            discoveredOn: discoveredOn,
            contactId: contactId,
            deadlineMode: deadlineMode,
            deadlineDate: deadlineDate
        )
    }

    private func fill(_ initial: DefectForm?) {
        guard !loaded, let initial else { return }
        title = initial.title
        details = initial.details
        severity = initial.severity
        roomId = initial.roomId
        assetId = initial.assetId
        locationDetail = initial.locationDetail
        discoveredOn = initial.discoveredOn
        contactId = initial.contactId
        deadlineMode = initial.deadlineMode
        deadlineDate = initial.deadlineDate
        loaded = true
    }
}
