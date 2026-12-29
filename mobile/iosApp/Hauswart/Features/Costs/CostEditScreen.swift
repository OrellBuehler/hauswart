import shared
import SwiftUI

/// What the full entry form holds, as Swift values the fields bind to; `kotlin` is the form the store takes.
struct CostFields {
    var bookId = ""
    var title = ""
    var amount = ""
    var refund = false
    var currency = ""
    var date = ""
    var category = ""
    var assetId = ""
    var payee = ""
    var notes = ""
    var paidByUserId = ""
    var splitMode = "ownership"
    var splitTouched = false
    var participants: [String] = []
    var shares: [String: String] = [:]
    var customSplitBy = "percent"
    var shareAmounts: [String: String] = [:]
    var sharesTypedIn = ""
    var countsAsExpense = true
    var countsTouched = false
    var deductible = "unknown"
    var tagIds: [String] = []
    var severalPayers = false
    var payerAmounts: [String: String] = [:]
    var exchangeRate = ""
    var convertedAmount = ""
    var conversionTypedIn = ""
    var shareParts: [String: String] = [:]

    init() {}

    init(_ form: CostForm) {
        bookId = form.bookId
        title = form.title
        amount = form.amount
        refund = form.refund
        currency = form.currency
        date = form.date
        category = form.category
        assetId = form.assetId
        payee = form.payee
        notes = form.notes
        paidByUserId = form.paidByUserId
        splitMode = form.splitMode
        splitTouched = form.splitTouched
        participants = form.participants
        shares = form.shares
        customSplitBy = form.customSplitBy
        shareAmounts = form.shareAmounts
        sharesTypedIn = form.sharesTypedIn
        countsAsExpense = form.countsAsExpense
        countsTouched = form.countsTouched
        deductible = form.deductible
        tagIds = form.tagIds
        severalPayers = form.severalPayers
        payerAmounts = form.payerAmounts
        exchangeRate = form.exchangeRate
        convertedAmount = form.convertedAmount
        conversionTypedIn = form.conversionTypedIn
        shareParts = form.shareParts
    }

    var kotlin: CostForm {
        CostForm(
            bookId: bookId,
            title: title,
            amount: amount,
            refund: refund,
            currency: currency,
            date: date,
            category: category,
            assetId: assetId,
            payee: payee,
            notes: notes,
            paidByUserId: paidByUserId,
            splitMode: splitMode,
            splitTouched: splitTouched,
            participants: participants,
            shares: shares,
            customSplitBy: customSplitBy,
            shareAmounts: shareAmounts,
            sharesTypedIn: sharesTypedIn,
            countsAsExpense: countsAsExpense,
            countsTouched: countsTouched,
            deductible: deductible,
            tagIds: tagIds,
            severalPayers: severalPayers,
            payerAmounts: payerAmounts,
            exchangeRate: exchangeRate,
            convertedAmount: convertedAmount,
            conversionTypedIn: conversionTypedIn,
            shareParts: shareParts
        )
    }
}

/// Books an entry (`id` nil) or edits one. Presented as a sheet. `bookArg` is a book id or `all`; `assetId` ties a new
/// entry to a device. With `outboxId` it changes an entry that was made without the server and is not sent yet. With
/// `quick` it goes on with what was typed in the quick entry.
struct CostEditScreen: View {
    private let editsPending: Bool
    @StateObject private var model: Observed<CostEditStore, CostEditState>
    @Environment(\.dismiss) private var dismiss

    @State private var loaded = false
    @State private var fields = CostFields()
    @State private var intake = ReceiptIntake()

    init(id: String?, bookArg: String?, assetId: String?, outboxId: String? = nil) {
        editsPending = outboxId != nil
        var requested: String?
        if let bookArg {
            let book = CostsSupportKt.bookOfArg(arg: bookArg)
            requested = (book == nil || book == "") ? nil : book
        }
        _model = StateObject(
            wrappedValue: Observed(CostEditStore(
                app: AppEnv.app,
                id: id,
                requestedBook: requested,
                requestedAsset: assetId,
                outboxId: outboxId
            ))
        )
    }

    init(quick: QuickHandover) {
        editsPending = false
        _model = StateObject(wrappedValue: Observed(CostEditStore(app: AppEnv.app, quick: quick)))
    }

    var body: some View {
        let state = model.state
        NavigationStack {
            content(state)
                .navigationTitle(state.isNew && !editsPending ? tr("cost_new") : tr("cost_edit_title"))
                .navigationBarTitleDisplayMode(.inline)
                .formToolbar(
                    saving: state.saving,
                    canSave: loaded && !state.queued,
                    draft: loaded && !state.queued ? AnyHashable([AnyHashable(fields.kotlin), AnyHashable(state.receipt.path)]) : nil,
                    changed: state.handedOver,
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

    @ViewBuilder
    private func content(_ state: CostEditState) -> some View {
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

    private func form(_ state: CostEditState) -> some View {
        let view = model.store.view(form: fields.kotlin)
        let errors = state.fieldErrors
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
                    }
                )
                .disabled(state.saving)
            }
            Section {
                if state.books.count > 1 {
                    Picker(tr("cost_book"), selection: bookBinding) {
                        ForEach(state.books, id: \.id) { book in
                            Text(book.name).tag(book.id)
                        }
                    }
                    FieldError(text: errors["bookId"])
                    if let note = state.bookNote {
                        Text(note)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                TextEntry(label: tr("cost_title"), text: $fields.title, error: errors["title"])
                MoneyEntry(
                    label: tr("cost_amount"),
                    text: $fields.amount,
                    currency: fields.currency,
                    error: errors["amountMinor"]
                )
                .disabled(state.fuelOwned)
                DateEntry(label: tr("cost_date"), value: $fields.date, error: errors["date"], clearable: false)
                    .disabled(state.fuelOwned)
                ChoiceEntry(
                    label: tr("cost_category"),
                    selection: categoryBinding,
                    options: categoryChoices(state.categories, selected: fields.category)
                )
                FieldError(text: errors["category"])
                if let note = state.fuelNote {
                    Text(note)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            BankMatchesSection(
                matches: state.matches,
                onChoose: { model.store.chooseMatch(id: $0) },
                onRetry: { model.store.matchesFor(form: fields.kotlin) }
            )
            MoreSections(filled: Int(view.moreFilled), summary: view.moreSummary, invalid: view.moreInvalid) {
                Section {
                    ToggleEntry(label: tr("cost_kind_refund"), isOn: $fields.refund, hint: tr("cost_kind_refund_hint"))
                        .disabled(state.fuelOwned)
                    CurrencyEntry(
                        label: tr("cost_currency"),
                        selection: currencyBinding,
                        error: errors["currency"]
                    )
                    .disabled(state.fuelOwned)
                } header: {
                    FormHeading(text: tr("cost_amount"))
                }
                if let conversion = view.conversion {
                    Section {
                        ConversionEditor(
                            conversion: conversion,
                            onRate: { fields = CostFields(model.store.withRate(form: fields.kotlin, text: $0)) },
                            onConverted: {
                                fields = CostFields(model.store.withConvertedAmount(form: fields.kotlin, text: $0))
                            },
                            onClear: { fields = CostFields(model.store.clearConversion(form: fields.kotlin)) }
                        )
                    } header: {
                        FormHeading(text: tr("m_conversion_title", ["currency": conversion.householdCurrency]))
                    }
                }
                Section {
                    if view.payers != nil {
                        Toggle(tr("m_payers_several"), isOn: severalPayersBinding)
                    }
                    if let payers = view.payers, payers.several {
                        PayersEditor(
                            payers: payers,
                            error: state.payerError,
                            onAmount: { personId, text in
                                fields = CostFields(
                                    model.store.withPayerAmount(form: fields.kotlin, userId: personId, text: text)
                                )
                            },
                            onRest: { fields = CostFields(model.store.takePayerRest(form: fields.kotlin, userId: $0)) }
                        )
                    } else {
                        Picker(tr("cost_paid_by"), selection: $fields.paidByUserId) {
                            Text(tr("cost_payer_none")).tag("")
                            ForEach(state.people, id: \.id) { person in
                                Text(person.label).tag(person.id)
                            }
                        }
                        FieldError(text: state.payerError)
                        if fields.paidByUserId.isEmpty {
                            Text(tr("cost_payer_missing_hint"))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Picker(tr("cost_split"), selection: splitBinding) {
                        ForEach(state.splitModes, id: \.value) { mode in
                            Text(mode.label).tag(mode.value)
                        }
                    }
                    if !view.splitHint.isEmpty {
                        Text(view.splitHint)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    if view.showParticipants {
                        ForEach(state.people, id: \.id) { person in
                            Toggle(person.label, isOn: participantBinding(person.id))
                        }
                        FieldError(text: state.participantsError)
                    }
                    if let split = view.customSplit {
                        CustomSplitEditor(
                            split: split,
                            error: state.splitError,
                            onSplitBy: { fields = CostFields(model.store.withSplitBy(form: fields.kotlin, splitBy: $0)) },
                            onValue: { userId, text in
                                fields = CostFields(model.store.withShare(form: fields.kotlin, userId: userId, text: text))
                            },
                            onSpread: { fields = CostFields(model.store.equalizeShares(form: fields.kotlin)) },
                            onRest: { fields = CostFields(model.store.takeRest(form: fields.kotlin, userId: $0)) }
                        )
                    }
                    ForEach(view.preview, id: \.userId) { line in
                        LabeledContent(line.name + " · " + line.percent, value: line.amount)
                            .font(.subheadline)
                    }
                    TextEntry(
                        label: tr("cost_payee"),
                        text: $fields.payee,
                        error: errors["payee"],
                        capitalization: .words
                    )
                    ToggleEntry(label: tr("cost_counts_as_expense"), isOn: countsBinding, hint: view.countsHint)
                    if view.taxClassApplies {
                        ChoiceEntry(
                            label: tr("cost_deductible"),
                            selection: $fields.deductible,
                            options: state.deductibles.map { Choice(value: $0.value, label: $0.label) }
                        )
                    }
                } header: {
                    FormHeading(text: tr("cost_form_payment"))
                }
                Section {
                    Picker(tr("cost_asset"), selection: $fields.assetId) {
                        Text(tr("cost_no_asset")).tag("")
                        ForEach(state.assets, id: \.value) { asset in
                            Text(asset.label).tag(asset.value)
                        }
                    }
                    .disabled(state.fuelOwned)
                    if !state.tags.isEmpty {
                        CostChipGrid(
                            options: state.tags.map { Choice(value: $0.id, label: $0.name) },
                            isSelected: { fields.tagIds.contains($0) },
                            onTap: { fields = CostFields(model.store.toggleTag(form: fields.kotlin, tagId: $0)) }
                        )
                    }
                    TextEntry(label: tr("cost_notes"), text: $fields.notes, error: errors["notes"], multiline: true)
                } header: {
                    FormHeading(text: tr("cost_form_links"))
                }
            }
        }
        .receiptIntake($intake, receipt: model.store.receipt, state: state.receipt, onRead: takeReceipt)
    }

    private func takeReceipt() {
        fields = CostFields(model.store.withReceipt(form: fields.kotlin))
    }

    private var matchKey: String {
        fields.amount + "|" + (fields.refund ? "1" : "0") + "|" + fields.currency + "|" + fields.date
    }

    private var bookBinding: Binding<String> {
        Binding(
            get: { fields.bookId },
            set: { fields = CostFields(model.store.withBook(form: fields.kotlin, bookId: $0)) }
        )
    }

    private var categoryBinding: Binding<String> {
        Binding(
            get: { fields.category },
            set: { fields = CostFields(model.store.withCategory(form: fields.kotlin, category: $0)) }
        )
    }

    private var splitBinding: Binding<String> {
        Binding(
            get: { fields.splitMode },
            set: { fields = CostFields(model.store.withSplitMode(form: fields.kotlin, mode: $0)) }
        )
    }

    private var currencyBinding: Binding<String> {
        Binding(
            get: { fields.currency },
            set: { fields = CostFields(model.store.withCurrency(form: fields.kotlin, text: $0)) }
        )
    }

    private var severalPayersBinding: Binding<Bool> {
        Binding(
            get: { fields.severalPayers },
            set: { fields = CostFields(model.store.withSeveralPayers(form: fields.kotlin, several: $0)) }
        )
    }

    private var countsBinding: Binding<Bool> {
        Binding(
            get: { fields.countsAsExpense },
            set: { fields = CostFields(model.store.withCounts(form: fields.kotlin, counts: $0)) }
        )
    }

    private func participantBinding(_ userId: String) -> Binding<Bool> {
        Binding(
            get: { fields.participants.contains(userId) },
            set: { _ in fields = CostFields(model.store.toggleParticipant(form: fields.kotlin, userId: userId)) }
        )
    }

    private func fill(_ initial: CostForm?) {
        guard !loaded, let initial else { return }
        fields = CostFields(initial)
        loaded = true
        model.store.matchesFor(form: fields.kotlin)
    }
}
