package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.FEATURE_IDEMPOTENCY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.feature.attachments.uploadAttachment
import ch.orellbuehler.hauswart.feature.attachments.uploadProblem
import ch.orellbuehler.hauswart.feature.files.fileMime
import ch.orellbuehler.hauswart.feature.files.formatBytes
import ch.orellbuehler.hauswart.feature.receipts.ReceiptGuess
import ch.orellbuehler.hauswart.feature.receipts.ReceiptReading
import ch.orellbuehler.hauswart.feature.receipts.ReceiptText
import ch.orellbuehler.hauswart.feature.receipts.readReceipt
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.FILE_MISSING
import ch.orellbuehler.hauswart.offline.OfflineFiles
import ch.orellbuehler.hauswart.offline.OutboxUpload
import ch.orellbuehler.hauswart.offline.Submitted
import ch.orellbuehler.hauswart.offline.partial
import kotlinx.io.files.Path

/** The receipt of a new entry as the form shows it. */
data class CostReceiptView(
    /** A receipt can be added: a new entry, a server that takes the `Idempotency-Key` and a device with a folder to keep it in. */
    val enabled: Boolean = false,
    /** The file on the device; empty while there is no receipt. */
    val path: String = "",
    /** "beleg.jpg, 1.2 MB" */
    val label: String = "",
    /** The text of it is still to be read, or being read. */
    val reading: Boolean = false,
    /** What was read and what is left to do; null while there is nothing to say. */
    val note: String? = null,
    /** The receipt is not in the household's currency: only the full form can take its amount. */
    val otherCurrency: Boolean = false,
    /** Why a file was not taken. */
    val error: String? = null,
)

/**
 * The receipt of a new entry, shared by the quick form and the full form: the file (a draft on the device until the entry is
 * saved, then an attachment of the entry, sent by the outbox) and what was read from it. A field takes what was read only while
 * nobody typed in it, and gives it back when the receipt is removed.
 */
class CostReceipt internal constructor(
    private val app: HauswartApp,
) {
    /** The form that holds the receipt shows [view] again. */
    internal var onChange: () -> Unit = {}

    private class File(
        val name: String,
        val mime: String,
        val size: Long,
        val path: String,
    )

    /** What a reading wrote into the form, so that a better reading may replace it and a removed receipt takes it back. */
    private class Filled(
        val amount: String? = null,
        val currency: String? = null,
        val payee: String? = null,
        val title: String? = null,
        val date: String? = null,
    )

    private var enabled = false
    private var file: File? = null
    private var reading = false
    private var found: ReceiptReading? = null
    private var filled = Filled()

    /** The receipt was just taken: it also fills what the person emptied since the last one. */
    private var fresh = false
    private var error: String? = null

    internal suspend fun enable() {
        enabled = app.household.supports(FEATURE_IDEMPOTENCY) && app.drafts.available && app.outbox.canKeep
        onChange()
    }

    /** Where a platform writes the receipt called [name]; null when none can be added. */
    fun draftPath(name: String): String? = if (enabled) app.drafts.newPath(name) else null

    /** Takes the file at [path] in place of the one before. Its text is read next ([read]). */
    fun take(path: String) {
        val size = app.drafts.sizeOf(path)
        val name = app.drafts.nameOf(path)
        val mime = fileMime(null, name)
        val problem = if (size == null) tr("m_attach_cannot_read") else uploadProblem(name, mime, size)
        if (size == null || problem != null) {
            app.drafts.delete(path)
            fail(problem.orEmpty())
            return
        }
        file?.let { if (it.path != path) app.drafts.delete(it.path) }
        file = File(name, mime, size, path)
        reading = true
        fresh = true
        found = null
        error = null
        onChange()
    }

    /** No file came of it (the platform could not read or write it): the form says so. */
    fun fail(message: String) {
        error = message
        onChange()
    }

    /** The recognised [texts] of the file at [path]; false when that file is not the receipt any more. With [guessFollows] it goes on with [refine]. */
    fun read(
        path: String,
        texts: List<ReceiptText>,
        guessFollows: Boolean,
    ): Boolean {
        if (file?.path != path) return false
        found = readReceipt(texts, app.household.currency, app.household.today())
        reading = guessFollows
        onChange()
        return true
    }

    /** What the language model of the device made of the file at [path], null when it had no answer. */
    fun refine(
        path: String,
        guess: ReceiptGuess?,
    ): Boolean {
        if (file?.path != path) return false
        if (guess != null) found = found?.refined(guess)
        reading = false
        onChange()
        return true
    }

    /** What the language model of the device is given to read. */
    fun promptText(): String = found?.promptText.orEmpty()

    internal fun fill(
        form: QuickForm,
        today: String,
    ): QuickForm {
        val read = found
        val amount = read?.amount?.takeIf { it.currency == app.household.currency }?.let { amountInput(it.minor, app.household.currency) }
        val next =
            form.copy(
                amount = replaced(form.amount, "", filled.amount, amount),
                payee = replaced(form.payee, "", filled.payee, read?.payee),
                date = replaced(form.date, today, filled.date, read?.date),
            )
        filled = Filled(amount = amount, payee = read?.payee, date = read?.date)
        if (read != null) fresh = false
        return next
    }

    /** [withCurrency] is the form after a change of the currency, which starts the conversion again. */
    internal fun fill(
        form: CostForm,
        today: String,
        withCurrency: (CostForm, String) -> CostForm,
    ): CostForm {
        val read = found
        val household = app.household.currency
        val currency = read?.amount?.currency
        val amount = read?.amount?.let { amountInput(it.minor, currency ?: household) }
        val takesAmount = form.amount.isBlank() || form.amount == filled.amount
        val wanted = if (takesAmount) replaced(form.currency, household, filled.currency, currency) else form.currency
        val base = if (wanted == form.currency) form else withCurrency(form, wanted)
        val fits = currency == null || base.currency == currency
        val next =
            base.copy(
                amount = replaced(form.amount, "", filled.amount, amount.takeIf { fits }),
                payee = replaced(form.payee, "", filled.payee, read?.payee),
                title = replaced(form.title, "", filled.title, read?.payee?.take(COST_TITLE_MAX)),
                date = replaced(form.date, today, filled.date, read?.date),
            )
        filled = Filled(amount.takeIf { fits }, currency.takeIf { fits }, read?.payee, read?.payee?.take(COST_TITLE_MAX), read?.date)
        if (read != null) fresh = false
        return next
    }

    /** [current] when a person typed (or emptied) it, else what was [read], else the value the field starts with. */
    private fun replaced(
        current: String,
        start: String,
        before: String?,
        read: String?,
    ): String {
        val untouched = current == before || ((fresh || before == null) && (current.isBlank() || current == start))
        return if (untouched) read ?: start else current
    }

    /** Removes the receipt with its file. What it filled in is taken back by the next [fill]. */
    fun remove() {
        file?.let { app.drafts.delete(it.path) }
        forget()
    }

    /** The file belongs to the outbox now, or to the entry on the server. */
    private fun forget() {
        file = null
        found = null
        reading = false
        error = null
        onChange()
    }

    /**
     * `Outbox.submitCost` with the receipt, which the outbox attaches once the entry exists. A receipt the server refuses leaves the
     * entry booked, so that counts as sent: the outbox keeps the receipt and says why. After any other refusal the form has it back.
     */
    internal suspend fun submit(
        request: CostsCreateRequest,
        key: String,
    ): Submitted {
        val uploads = listOfNotNull(file?.let { OutboxUpload(OWNER, it.name, it.mime, sourcePath = it.path) })
        val submitted = app.outbox.submitCost(request, key, uploads)
        when (submitted) {
            is Submitted.Sent, Submitted.Queued -> forget()
            is Submitted.Refused -> {
                val kept = app.outbox.itemOf(submitted.itemId)
                if (kept?.partial == true) {
                    forget()
                    return Submitted.Sent(kept.createdId.orEmpty())
                }
                app.outbox.discard(submitted.itemId, giveBack = uploads.map { it.sourcePath })
            }
            Submitted.NotKept, Submitted.Full, Submitted.FullBytes -> Unit
        }
        return submitted
    }

    /**
     * Books the entry and attaches the receipt without the outbox, for a device that keeps nothing. Both go under a key of the save, so
     * that trying again after a receipt that failed does not book a second entry.
     */
    internal suspend fun sendDirectly(
        request: CostsCreateRequest,
        key: String,
    ): String {
        val id =
            app.api.costs
                .costsCreate(request)
                .id
        val held = file ?: return id
        val bytes = OfflineFiles.bytes(Path(held.path))
        if (bytes == null) {
            fail(tr("m_attach_cannot_read"))
            throw ApiException(0, FILE_MISSING, "The receipt is not on the device any more")
        }
        uploadAttachment(app, OWNER, id, held.name, held.mime, bytes, idempotencyKey = "$key:f0")
        remove()
        return id
    }

    internal fun view(): CostReceiptView {
        val held = file
        val other = found?.amount?.currency?.takeIf { it != app.household.currency }
        return CostReceiptView(
            enabled = enabled,
            path = held?.path.orEmpty(),
            label = held?.let { "${it.name}, ${formatBytes(it.size)}" }.orEmpty(),
            reading = reading,
            note = if (held == null) null else found?.let(::noteOf),
            otherCurrency = held != null && other != null,
            error = error,
        )
    }

    private fun noteOf(read: ReceiptReading): String {
        if (read.isEmpty) return tr("m_cost_receipt_nothing")
        val amount = read.amount
        val what =
            listOfNotNull(
                read.payee,
                read.date?.let(Dates::format),
                amount?.let { Money.format(it.minor, it.currency ?: app.household.currency) },
            )
        val check = tr(if (amount != null && !read.amountNamed) "m_cost_receipt_check_amount" else "m_cost_receipt_check")
        return tr("m_cost_receipt_found", "what" to what.joinToString(" · ")) + " " + check
    }

    private companion object {
        const val OWNER = "cost"
    }
}
