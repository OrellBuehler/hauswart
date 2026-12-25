package ch.orellbuehler.hauswart.android.ui.costs

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.CheckboxRow
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.CurrencyField
import ch.orellbuehler.hauswart.android.ui.components.DateField
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.MoneyField
import ch.orellbuehler.hauswart.android.ui.components.MoreFields
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.QueuedNotice
import ch.orellbuehler.hauswart.android.ui.components.SaveBar
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SwitchField
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.components.rememberFormLeave
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.costs.CostEditStore
import ch.orellbuehler.hauswart.feature.costs.CostOption
import ch.orellbuehler.hauswart.feature.costs.QuickHandover
import ch.orellbuehler.hauswart.feature.costs.bookOfArg
import ch.orellbuehler.hauswart.i18n.tr

/**
 * Books an entry ([id] null) or edits one. [bookArg] is a book id or `all`; [assetId] ties a new entry to a device. With
 * [outboxId] it changes an entry that was made without the server and has not been sent yet. With [quick] it goes on with what was
 * typed in the quick entry.
 */
@Composable
fun CostEditScreen(
    nav: NavController,
    id: String?,
    bookArg: String?,
    assetId: String?,
    outboxId: String? = null,
    quick: QuickHandover? = null,
) {
    val store =
        rememberStore(key = outboxId ?: id ?: "new") {
            if (quick != null) CostEditStore(it, quick) else CostEditStore(it, id, bookOfArg(bookArg)?.ifEmpty { null }, assetId, outboxId)
        }
    val state = store.collect()
    val initial = state.initial
    val loadError = state.loadError
    var form by remember(initial) { mutableStateOf(initial) }

    LaunchedEffect(state.savedId) { if (state.savedId != null) nav.popBackStack() }
    LaunchedEffect(form?.amount, form?.refund, form?.currency, form?.date) { form?.let(store::matchesFor) }

    val changed = state.handedOver || form != initial
    val leave = rememberFormLeave(dirty = form != null && changed && !state.queued, onLeave = { nav.popBackStack() })
    AppScaffold(
        title = tr(if (state.isNew && outboxId == null) "cost_new" else "cost_edit_title"),
        onBack = leave,
        bottomBar = { if (form != null && !state.queued) SaveBar(onSave = { form?.let(store::save) }, pending = state.saving) },
    ) { padding ->
        val current = form
        when {
            state.queued -> QueuedNotice(tr("m_outbox_queued_cost"), onClose = { nav.popBackStack() }, modifier = Modifier.padding(padding))
            current != null -> {
                val view = store.view(current)
                val errors = state.fieldErrors
                Column(
                    Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(ScreenPadding),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    state.offlineText?.let { OfflineNote(it) }
                    if (state.books.size > 1) {
                        ChoiceField(
                            label = tr("cost_book"),
                            value = current.bookId,
                            options = state.books.map { it.id to it.name },
                            onChange = { form = store.withBook(current, it) },
                            error = errors["bookId"],
                        )
                        state.bookNote?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    TextField(
                        label = tr("cost_title"),
                        value = current.title,
                        onChange = { form = current.copy(title = it) },
                        error = errors["title"],
                        capitalization = KeyboardCapitalization.Sentences,
                    )
                    MoneyField(
                        label = tr("cost_amount"),
                        value = current.amount,
                        onChange = { form = current.copy(amount = it) },
                        currency = current.currency,
                        error = errors["amountMinor"],
                        enabled = !state.fuelOwned,
                    )
                    DateField(
                        label = tr("cost_date"),
                        value = current.date,
                        onChange = { form = current.copy(date = it) },
                        error = errors["date"],
                        clearable = false,
                        enabled = !state.fuelOwned,
                    )
                    ChoiceField(
                        label = tr("cost_category"),
                        value = current.category,
                        options = state.categories.map { it.value to it.label },
                        onChange = { form = store.withCategory(current, it) },
                        error = errors["category"],
                    )
                    state.fuelNote?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    BankMatchesSection(state.matches, store::chooseMatch, onRetry = { store.matchesFor(current) })
                    MoreFields(filled = view.moreFilled, summary = view.moreSummary, invalid = view.moreInvalid) {
                        FormSection(tr("cost_amount")) {
                            SwitchField(
                                label = tr("cost_kind_refund"),
                                hint = tr("cost_kind_refund_hint"),
                                checked = current.refund,
                                onChange = { form = current.copy(refund = it) },
                                enabled = !state.fuelOwned,
                            )
                            CurrencyField(
                                label = tr("cost_currency"),
                                value = current.currency,
                                onChange = { form = store.withCurrency(current, it) },
                                error = errors["currency"],
                                enabled = !state.fuelOwned,
                            )
                            view.conversion?.let { conversion ->
                                Text(
                                    tr("m_conversion_title", "currency" to conversion.householdCurrency),
                                    style = MaterialTheme.typography.labelLarge,
                                )
                                ConversionEditor(
                                    conversion = conversion,
                                    onRate = { form = store.withRate(current, it) },
                                    onConverted = { form = store.withConvertedAmount(current, it) },
                                    onClear = { form = store.clearConversion(current) },
                                )
                            }
                        }
                        FormSection(tr("cost_form_payment")) {
                            val payers = view.payers
                            if (payers != null) {
                                SwitchField(
                                    label = tr("m_payers_several"),
                                    checked = current.severalPayers,
                                    onChange = { form = store.withSeveralPayers(current, it) },
                                )
                            }
                            if (payers != null && payers.several) {
                                PayersEditor(
                                    payers = payers,
                                    error = state.payerError,
                                    onAmount = { personId, text -> form = store.withPayerAmount(current, personId, text) },
                                    onRest = { form = store.takePayerRest(current, it) },
                                )
                            } else {
                                ChoiceField(
                                    label = tr("cost_paid_by"),
                                    value = current.paidByUserId,
                                    options = listOf("" to tr("cost_payer_none")) + state.people.map { it.id to it.label },
                                    onChange = { form = current.copy(paidByUserId = it) },
                                    error = state.payerError,
                                )
                                if (current.paidByUserId.isEmpty()) {
                                    Text(
                                        tr("cost_payer_missing_hint"),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            ChoiceField(
                                label = tr("cost_split"),
                                value = current.splitMode,
                                options = state.splitModes.map { it.value to it.label },
                                onChange = { form = store.withSplitMode(current, it) },
                                error = errors["splitMode"],
                            )
                            if (view.splitHint.isNotEmpty()) {
                                Text(
                                    view.splitHint,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (view.showParticipants) {
                                Text(tr("cost_for_whom"), style = MaterialTheme.typography.labelLarge)
                                state.people.forEach { person ->
                                    CheckboxRow(
                                        label = person.label,
                                        checked = person.id in current.participants,
                                        onChange = { form = store.toggleParticipant(current, person.id) },
                                    )
                                }
                                state.participantsError?.let { InlineError(it) }
                            }
                            view.customSplit?.let { split ->
                                CustomSplitEditor(
                                    split = split,
                                    error = state.splitError,
                                    onSplitBy = { form = store.withSplitBy(current, it) },
                                    onValue = { userId, text -> form = store.withShare(current, userId, text) },
                                    onSpread = { form = store.equalizeShares(current) },
                                    onRest = { form = store.takeRest(current, it) },
                                )
                            }
                            view.preview.forEach { line ->
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(line.name + " · " + line.percent, style = MaterialTheme.typography.bodyMedium)
                                    Text(line.amount, style = MaterialTheme.typography.bodyMedium)
                                }
                            }
                            TextField(
                                label = tr("cost_payee"),
                                value = current.payee,
                                onChange = { form = current.copy(payee = it) },
                                error = errors["payee"],
                                capitalization = KeyboardCapitalization.Words,
                            )
                            SwitchField(
                                label = tr("cost_counts_as_expense"),
                                hint = view.countsHint,
                                checked = current.countsAsExpense,
                                onChange = { form = store.withCounts(current, it) },
                            )
                            if (view.taxClassApplies) {
                                ChoiceField(
                                    label = tr("cost_deductible"),
                                    value = current.deductible,
                                    options = state.deductibles.map { it.value to it.label },
                                    onChange = { form = current.copy(deductible = it) },
                                    error = errors["deductible"],
                                )
                            }
                        }
                        FormSection(tr("cost_form_links")) {
                            ChoiceField(
                                label = tr("cost_asset"),
                                value = current.assetId,
                                options = listOf("" to tr("cost_no_asset")) + state.assets.map { it.value to it.label },
                                onChange = { form = current.copy(assetId = it) },
                                error = errors["assetId"],
                                enabled = !state.fuelOwned,
                            )
                            if (state.tags.isNotEmpty()) {
                                Text(tr("cost_tags"), style = MaterialTheme.typography.labelLarge)
                                MultiChips(
                                    options = state.tags.map { CostOption(it.id, it.name) },
                                    selected = current.tagIds,
                                    onToggle = { form = store.toggleTag(current, it) },
                                )
                            }
                            TextField(
                                label = tr("cost_notes"),
                                value = current.notes,
                                onChange = { form = current.copy(notes = it) },
                                error = errors["notes"],
                                singleLine = false,
                                minLines = 3,
                                capitalization = KeyboardCapitalization.Sentences,
                            )
                        }
                    }
                    state.error?.let { InlineError(it.message) }
                }
            }
            loadError != null -> ErrorBox(loadError, Modifier.padding(padding), onRetry = store::retry)
            else -> LoadingBox(Modifier.padding(padding))
        }
    }
}
