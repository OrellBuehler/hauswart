import PhotosUI
import QuickLook
import shared
import SwiftUI
import UniformTypeIdentifiers

/// What the receipt section of a form asked for. The form presents it (`receiptIntake`): a row of a list may leave the screen.
struct ReceiptIntake {
    var scanning = false
    var choosingPhoto = false
    var choosingFile = false
    var preview: URL?
}

/// The receipt of a new entry: scan it or pick it, see what was read, look at it or remove it.
struct ReceiptSection: View {
    let state: CostReceiptView
    @Binding var intake: ReceiptIntake
    let onRemove: () -> Void
    /// The quick form only: where a receipt in another currency is entered.
    var onFullForm: (() -> Void)? = nil

    var body: some View {
        Section {
            if state.path.isEmpty {
                add
                Text(tr("m_cost_receipt_hint"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                file
                if state.reading {
                    Text(tr("m_cost_receipt_reading"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else if let note = state.note {
                    Text(note)
                        .font(.footnote)
                }
                if state.otherCurrency, let onFullForm {
                    Text(tr("m_cost_receipt_other_currency"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Button(tr("quick_full_form"), action: onFullForm)
                }
            }
            FieldError(text: state.error)
        } header: {
            FormHeading(text: tr("quick_receipt_file"))
        }
    }

    @ViewBuilder
    private var add: some View {
        if DocumentCamera.isSupported {
            HStack {
                Button {
                    intake.scanning = true
                } label: {
                    Label(tr("m_cost_receipt_scan"), systemImage: "doc.viewfinder")
                }
                .buttonStyle(.borderless)
                Spacer(minLength: 8)
                Menu {
                    sources
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .iconButtonTarget()
                }
                .accessibilityLabel(tr("m_cost_receipt_add"))
            }
        } else {
            Menu {
                sources
            } label: {
                Label(tr("m_cost_receipt_add"), systemImage: "doc.viewfinder")
            }
        }
    }

    @ViewBuilder
    private var sources: some View {
        Button {
            intake.choosingPhoto = true
        } label: {
            Label(tr("m_attach_from_library"), systemImage: "photo.on.rectangle")
        }
        Button {
            intake.choosingFile = true
        } label: {
            Label(tr("attach_choose_file"), systemImage: "doc")
        }
    }

    private var file: some View {
        HStack(spacing: 12) {
            Button {
                intake.preview = URL(fileURLWithPath: state.path)
            } label: {
                Label(state.label, systemImage: "doc.text.magnifyingglass")
                    .lineLimit(1)
            }
            .buttonStyle(.borderless)
            Spacer(minLength: 0)
            if state.reading {
                ProgressView()
                    .accessibilityHidden(true)
            }
            Button(action: onRemove) {
                Image(systemName: "trash")
                    .iconButtonTarget()
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(tr("quick_receipt_remove"))
        }
    }
}

extension View {
    /// The camera, the pickers and the preview of a `ReceiptSection`, and the reading of the receipt it holds. `onRead` is called
    /// each time more of it is known, for the form to take it over.
    func receiptIntake(
        _ intake: Binding<ReceiptIntake>,
        receipt: CostReceipt,
        state: CostReceiptView,
        onRead: @escaping () -> Void
    ) -> some View {
        modifier(ReceiptIntakeModifier(intake: intake, receipt: receipt, state: state, onRead: onRead))
    }
}

private struct ReceiptIntakeModifier: ViewModifier {
    @Binding var intake: ReceiptIntake
    let receipt: CostReceipt
    let state: CostReceiptView
    let onRead: () -> Void
    @State private var photoItem: PhotosPickerItem? = nil

    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: $intake.choosingPhoto, selection: $photoItem, matching: .images)
            .onChange(of: photoItem) { _, item in
                guard let item else { return }
                photoItem = nil
                _ = item.loadTransferable(type: Data.self) { result in
                    DispatchQueue.main.async {
                        let data = try? result.get()
                        keep(data.flatMap { PickedImages.downscaledJPEG(from: $0) }, as: PickedImages.photoName())
                    }
                }
            }
            .fileImporter(
                isPresented: $intake.choosingFile,
                allowedContentTypes: [.pdf, .image],
                allowsMultipleSelection: false
            ) { result in
                switch result {
                case let .success(urls):
                    if let url = urls.first { importFile(url) }
                case .failure:
                    receipt.fail(message: tr("m_attach_cannot_read"))
                }
            }
            .fullScreenCover(isPresented: $intake.scanning) {
                DocumentCamera(
                    onDocument: { data, fileExtension in
                        intake.scanning = false
                        keep(data, as: "scan-\(Int(Date().timeIntervalSince1970)).\(fileExtension)")
                    },
                    onCancel: { intake.scanning = false }
                )
                .ignoresSafeArea()
            }
            .quickLookPreview($intake.preview)
            .task(id: state.path) { await read() }
    }

    private func keep(_ data: Data?, as name: String) {
        guard let data else {
            receipt.fail(message: tr("m_attach_cannot_read"))
            return
        }
        write(name) { try data.write(to: $0, options: .atomic) }
    }

    private func importFile(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
        if url.pathExtension.lowercased() == "pdf" {
            write(url.lastPathComponent) { try FileManager.default.copyItem(at: url, to: $0) }
        } else {
            keep(PickedImages.downscaledJPEG(at: url), as: url.deletingPathExtension().lastPathComponent + ".jpg")
        }
    }

    /// Writes the receipt to a draft file of the store; only its path crosses into the store.
    private func write(_ name: String, _ writer: (URL) throws -> Void) {
        guard let path = receipt.draftPath(name: name) else {
            receipt.fail(message: tr("m_attach_cannot_read"))
            return
        }
        do {
            try writer(URL(fileURLWithPath: path))
            receipt.take(path: path)
        } catch {
            NSLog("the receipt could not be kept: %@", error.localizedDescription)
            receipt.fail(message: tr("m_attach_cannot_read"))
        }
    }

    /// The rules of the shared code answer at once; the language model, where there is one, corrects them a moment later.
    @MainActor
    private func read() async {
        let path = state.path
        guard !path.isEmpty, state.reading else { return }
        let url = URL(fileURLWithPath: path)
        let (picture, fragments) = await _Concurrency.Task.detached(priority: .userInitiated) {
            let pictures = ReceiptReader.pictures(of: url)
            return (pictures.first, ReceiptReader.text(in: pictures))
        }.value
        if _Concurrency.Task.isCancelled { return }
        let texts = fragments.map {
            ReceiptText(
                text: $0.text,
                leftX: $0.leftX,
                leftY: $0.leftY,
                rightX: $0.rightX,
                rightY: $0.rightY,
                height: $0.height,
                page: Int32($0.page)
            )
        }
        let asks = !texts.isEmpty && ReceiptModel.isReady
        guard receipt.read(path: path, texts: texts, guessFollows: asks) else { return }
        onRead()
        if !asks { return }
        let answer = await ReceiptModel.answer(text: receipt.promptText(), picture: picture)
        if _Concurrency.Task.isCancelled { return }
        let guess = answer.map { ReceiptGuess(payee: $0.shop, date: $0.date, amount: $0.amount) }
        if receipt.refine(path: path, guess: guess) { onRead() }
    }
}
