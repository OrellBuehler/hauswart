import shared
import SwiftUI

/// What the quick form holds, as Swift values the fields bind to; `kotlin` is the form the store takes.
struct QuickFields {
    var amount = ""
    var category = ""
    var title = ""
    var payee = ""
    var date = ""
    var bookId = ""
    var paidByUserId = ""
    var participants: [String] = []
    var participantsTouched = false
    var notShared = false
    var splitCustom = false
    var customSplitBy = "percent"
    var shares: [String: String] = [:]
    var shareAmounts: [String: String] = [:]
    var sharesTypedIn = ""

    init() {}

    init(_ form: QuickForm) {
        amount = form.amount
        category = form.category
        title = form.title
        payee = form.payee
        date = form.date
        bookId = form.bookId
        paidByUserId = form.paidByUserId
        participants = form.participants
        participantsTouched = form.participantsTouched
        notShared = form.notShared
        splitCustom = form.splitCustom
        customSplitBy = form.customSplitBy
        shares = form.shares
        shareAmounts = form.shareAmounts
        sharesTypedIn = form.sharesTypedIn
    }

    var kotlin: QuickForm {
        QuickForm(
            amount: amount,
            category: category,
            title: title,
            payee: payee,
            date: date,
            bookId: bookId,
            paidByUserId: paidByUserId,
            participants: participants,
            participantsTouched: participantsTouched,
            notShared: notShared,
            splitCustom: splitCustom,
            customSplitBy: customSplitBy,
            shares: shares,
            shareAmounts: shareAmounts,
            sharesTypedIn: sharesTypedIn
        )
    }
}

/// The fast entry: the amount, what it was for, who paid and who it is for. Presented as a sheet; `bookArg` is a
/// book id or `all`. The full form takes its place in the same sheet with everything typed, so there is one form to save
/// and saving it closes the sheet.
struct QuickEntryScreen: View {
    let bookArg: String
    @State private var handover: QuickHandover? = nil

    var body: some View {
        if let handover {
            CostEditScreen(quick: handover)
        } else {
            QuickEntryForm(bookArg: bookArg) { handover = $0 }
        }
    }
}

private struct QuickEntryForm: View {
    private let onFullForm: (QuickHandover) -> Void
    @StateObject private var model: Observed<QuickEntryStore, QuickEntryState>
    @Environment(\.dismiss) private var dismiss
    @FocusState private var amountFocused: Bool

    @State private var loaded = false
    @State private var fields = QuickFields()
    @State private var expanded = false
    @State private var intake = ReceiptIntake()

    init(bookArg: String, onFullForm: @escaping (QuickHandover) -> Void) {
        self.onFullForm = onFullForm
        let requested = CostsSupportKt.bookOfArg(arg: bookArg)
        _model = StateObject(
            wrappedValue: Observed(QuickEntryStore(app: AppEnv.app, requestedBook: requested == "" ? nil : requested))
        )
    }

    var body: some View {
        let state = model.state
        NavigationStack {
            content(state)
                .navigationTitle(tr("quick_title"))
                .navigationBarTitleDisplayMode(.inline)
                .formToolbar(
                    saving: state.saving,
                    canSave: loaded && !state.queued,
                    saveLabel: saveLabel(),
                    draft: loaded && !state.queued ? AnyHashable([AnyHashable(fields.kotlin), AnyHashable(state.receipt.path)]) : nil,
                    onCancel: {
                        model.store.receipt.remove()
                        dismiss()
                    },
                    onSave: { model.store.save(form: fields.kotlin) }
                )
        }
        .onAppear { fill(state.initial) }
        .onChange(of: state.initial) { _, initial in
            fill(initial)
        }
        .onChange(of: state.savedId) { _, savedId in
            if savedId != nil { dismiss() }
        }
        .onChange(of: matchKey) { _, _ in
            if loaded { model.store.matchesFor(form: fields.kotlin) }
        }
    }

    private func saveLabel() -> String {
        loaded ? model.store.view(form: fields.kotlin, expanded: expanded).saveLabel : tr("quick_save")
    }

    @ViewBuilder
    private func content(_ state: QuickEntryState) -> some View {
        if state.queued {
            QueuedNotice(text: tr("m_outbox_queued_cost"), onClose: { dismiss() })
        } else if let error = state.loadError {
            ErrorView(error: error) { model.store.retry() }
        } else if !loaded {
            LoadingView()
        } else {
            form(state)
        }
    }

    private func form(_ state: QuickEntryState) -> some View {
        let view = model.store.view(form: fields.kotlin, expanded: expanded)
        return Form {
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
            if state.receipt.enabled {
                ReceiptSection(
                    state: state.receipt,
                    intake: $intake,
                    onRemove: {
                        model.store.receipt.remove()
                        takeReceipt()
                    },
                    onFullForm: { onFullForm(model.store.handover(form: fields.kotlin)) }
                )
                .disabled(state.saving)
            }
            Section {
                HStack {
                    TextField(tr("cost_amount"), text: $fields.amount)
                        .keyboardType(.decimalPad)
                        .font(.title2)
                        .focused($amountFocused)
                        .onAppear { amountFocused = state.receipt.path.isEmpty }
                    Text(state.currency)
                        .foregroundStyle(.secondary)
                }
                FieldError(text: state.fieldErrors["amountMinor"])
            }
            BankMatchesSection(
                matches: state.matches,
                onChoose: { model.store.chooseMatch(id: $0) },
                onRetry: { model.store.matchesFor(form: fields.kotlin) }
            )
            if !view.bookChips.isEmpty {
                Section {
                    CostChipGrid(
                        options: view.bookChips.map { Choice(value: $0.value, label: $0.label) },
                        isSelected: { $0 == fields.bookId },
                        onTap: { fields = QuickFields(model.store.withBook(form: fields.kotlin, bookId: $0)) }
                    )
                } header: {
                    FormHeading(text: tr("cost_book"))
                }
            }
            Section {
                CostChipGrid(
                    options: view.categoryChips.map { Choice(value: $0.value, label: $0.label) },
                    isSelected: { $0 == fields.category },
                    onTap: { fields = QuickFields(model.store.chooseCategory(form: fields.kotlin, category: $0)) }
                )
                if view.canExpand {
                    Button(view.expandLabel) { expanded.toggle() }
                        .buttonStyle(.borderless)
                }
                FieldError(text: state.fieldErrors["category"])
            } header: {
                FormHeading(text: tr("cost_category"))
            }
            MoreSections(filled: Int(view.moreFilled), summary: view.moreSummary, invalid: view.moreInvalid) {
                Section {
                    CostChipGrid(
                        options: state.payers.map { Choice(value: $0.value, label: $0.label) },
                        isSelected: { $0 == fields.paidByUserId },
                        onTap: { fields.paidByUserId = $0 }
                    )
                } header: {
                    FormHeading(text: tr("cost_paid_by"))
                }
                Section {
                    if view.customSplit == nil {
                        CostChipGrid(
                            options: whoOptions(state),
                            isSelected: { value in
                                value == QuickEntryForm.notSharedValue ? view.notSharedOn : fields.participants
                                    .contains(value)
                            },
                            onTap: { value in
                                if value == QuickEntryForm.notSharedValue {
                                    fields = QuickFields(model.store.chooseNotShared(form: fields.kotlin))
                                } else {
                                    fields = QuickFields(
                                        model.store.toggleParticipant(form: fields.kotlin, userId: value)
                                    )
                                }
                            }
                        )
                        Text(view.splitText)
                            .font(.footnote)
                            .foregroundStyle(view.unchosen ? Color.red : Color.secondary)
                        FieldError(text: state.fieldErrors["participants"])
                    }
                    ToggleEntry(label: tr("quick_split_custom"), isOn: customSplitBinding)
                    if let split = view.customSplit {
                        CustomSplitEditor(
                            split: split,
                            error: state.splitError,
                            onSplitBy: {
                                fields = QuickFields(model.store.withSplitBy(form: fields.kotlin, splitBy: $0))
                            },
                            onValue: { userId, text in
                                fields = QuickFields(
                                    model.store.withShare(form: fields.kotlin, userId: userId, text: text)
                                )
                            },
                            onSpread: { fields = QuickFields(model.store.equalizeShares(form: fields.kotlin)) },
                            onRest: { fields = QuickFields(model.store.takeRest(form: fields.kotlin, userId: $0)) }
                        )
                    }
                } header: {
                    FormHeading(text: tr("cost_for_whom"))
                }
                Section {
                    DateEntry(
                        label: tr("cost_date"),
                        value: $fields.date,
                        error: state.fieldErrors["date"],
                        clearable: false
                    )
                    TextEntry(
                        label: tr("cost_payee"),
                        text: $fields.payee,
                        error: state.fieldErrors["payee"],
                        capitalization: .words
                    )
                    TextEntry(label: tr("cost_title"), text: $fields.title, error: state.fieldErrors["title"])
                    Text(tr("quick_title_hint"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            Section {
                Button(tr("quick_full_form")) { onFullForm(model.store.handover(form: fields.kotlin)) }
                    .disabled(state.saving)
            }
        }
        .receiptIntake($intake, receipt: model.store.receipt, state: state.receipt, onRead: takeReceipt)
        .onChange(of: intake.scanning) { _, scanning in
            if scanning { amountFocused = false }
        }
    }

    private func takeReceipt() {
        fields = QuickFields(model.store.withReceipt(form: fields.kotlin))
    }

    private var matchKey: String {
        fields.amount + "|" + fields.date
    }

    private static let notSharedValue = "__not_shared"

    private var customSplitBinding: Binding<Bool> {
        Binding(
            get: { fields.splitCustom },
            set: { fields = QuickFields(model.store.withCustomSplit(form: fields.kotlin, on: $0)) }
        )
    }

    private func whoOptions(_ state: QuickEntryState) -> [Choice] {
        state.people.map { Choice(value: $0.id, label: $0.name) }
            + [Choice(value: QuickEntryForm.notSharedValue, label: tr("quick_split_not_shared"))]
    }

    private func fill(_ initial: QuickForm?) {
        guard !loaded, let initial else { return }
        fields = QuickFields(initial)
        loaded = true
        model.store.matchesFor(form: fields.kotlin)
    }
}
