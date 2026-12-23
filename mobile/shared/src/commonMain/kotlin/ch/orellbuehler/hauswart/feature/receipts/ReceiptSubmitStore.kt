package ch.orellbuehler.hauswart.feature.receipts

import ch.orellbuehler.hauswart.FEATURE_FUEL_RECEIPTS
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.core.formatNumber
import ch.orellbuehler.hauswart.feature.costs.CostKeys
import ch.orellbuehler.hauswart.feature.costs.CostOption
import ch.orellbuehler.hauswart.feature.costs.fetchOpenBooks
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.feature.costs.openOrdinaryBooks
import ch.orellbuehler.hauswart.feature.files.MAX_UPLOAD_BYTES
import ch.orellbuehler.hauswart.feature.files.UPLOAD_MIME_TYPES
import ch.orellbuehler.hauswart.feature.files.decodeBase64
import ch.orellbuehler.hauswart.feature.files.fileMime
import ch.orellbuehler.hauswart.feature.files.formatBytes
import ch.orellbuehler.hauswart.feature.files.isHeicMime
import ch.orellbuehler.hauswart.feature.files.isPdfMime
import ch.orellbuehler.hauswart.feature.garage.hasBattery
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.fetchAllAssets
import ch.orellbuehler.hauswart.feature.tasks.parseOdometer
import ch.orellbuehler.hauswart.feature.vehicles.VEHICLE_MAX_ODOMETER
import ch.orellbuehler.hauswart.feature.vehicles.odometerRefusalOf
import ch.orellbuehler.hauswart.feature.vehicles.odometerRefusalText
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.feature.vehicles.vehicle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.Submitted
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlin.math.roundToLong

/** The largest PDF an assistant is handed through the MCP connection. */
const val RECEIPT_PDF_READ_MAX_BYTES: Long = 4L * 1024 * 1024

/** The `kind` of a receipt in the queue (`POST /ai-tasks`). */
const val RECEIPT_KIND_PLAIN = "receipt"
const val RECEIPT_KIND_FUEL = "fuel_receipt"

/** The fields of the fuel receipt form that sit in the closed section "Weitere Angaben". */
val FUEL_RECEIPT_MORE_FIELDS: Set<String> = setOf("bookId", "note")

private const val MILLIONTHS = 1_000_000L

/**
 * What the form holds besides the file: [bookId] and [assetId] are empty for "leave it open". [assetId] is the device of a plain
 * receipt, the fields after it are those of a fuel receipt. An empty [kind], [vehicleId] or [fuelDate] stands for what the form
 * starts with (see [ReceiptSubmitStore.view]).
 */
data class ReceiptForm(
    val note: String = "",
    val bookId: String = "",
    val assetId: String = "",
    /** [RECEIPT_KIND_PLAIN] or [RECEIPT_KIND_FUEL]. */
    val kind: String = "",
    val vehicleId: String = "",
    /** The reading as typed. */
    val odometer: String = "",
    val fullTank: Boolean = true,
    /** `YYYY-MM-DD`. */
    val fuelDate: String = "",
)

/** A car a fuel receipt can be for. */
data class ReceiptCar(
    val id: String,
    val name: String,
    /** The unit its odometer counts in. */
    val unit: String,
    /** It is charged, not fuelled: "Ladebeleg". */
    val electric: Boolean,
    /** "Letzter Stand: 45'200 km am 02.11.2026.": for reference, never the value of the field. */
    val readingHint: String,
)

/** What the form shows around its fields, worked out from the form as it stands. */
data class ReceiptFormView(
    val kind: String,
    /** The form is that of a fuel receipt. */
    val fuel: Boolean,
    /** "Beleg" and "Tankbeleg"; empty while no fuel receipt is offered. */
    val kinds: List<CostOption>,
    val vehicleId: String,
    /** The cars, behind "Wähle das Fahrzeug." while none is chosen. */
    val vehicles: List<CostOption>,
    val odometerLabel: String,
    val odometerHint: String,
    val fullTankLabel: String,
    val fullTankHint: String,
    /** The day that is sent. */
    val fuelDate: String,
    /** How many fields of the closed section of a fuel receipt are filled. */
    val moreFilled: Int,
    /** One of them has an error: the section opens. */
    val moreInvalid: Boolean,
)

data class ReceiptSubmitState(
    val loading: Boolean = true,
    val loadError: UiError? = null,
    /** "Offen lassen" first, then the books that take entries. Empty when there is no choice to make. */
    val books: List<CostOption> = emptyList(),
    /** "Kein Gerät" first. */
    val assets: List<CostOption> = emptyList(),
    /** The cars a fuel receipt can be for; empty when the server takes none or the household has no car. */
    val cars: List<ReceiptCar> = emptyList(),
    val initial: ReceiptForm = ReceiptForm(),
    val fileName: String? = null,
    val fileSizeText: String? = null,
    /** Why the picked file cannot be sent. */
    val fileProblem: String? = null,
    /** A PDF the assistant cannot read through the MCP connection. */
    val fileWarning: String? = null,
    val saving: Boolean = false,
    val error: String? = null,
    val fieldErrors: Map<String, String> = emptyMap(),
    /** The upload got no answer: nothing is known about the task, the list is where to look. */
    val noAnswer: Boolean = false,
    /** The id of the queued receipt; the screen says so and offers to undo. */
    val createdId: String? = null,
    /** What to say about the receipt that was just queued: "Tankbeleg eingereicht.". */
    val sentText: String = "",
    /** The server could not be reached: the receipt is kept on the device with its photo and sent later. The screen says so. */
    val queued: Boolean = false,
    /** "Offline. Stand: vor 2 Stunden" while the choices are the last ones the device kept; null otherwise. */
    val offlineText: String? = null,
    /** Set after the receipt was taken back. */
    val undone: Boolean = false,
)

/**
 * Puts a photo or PDF of a receipt in the queue (`POST /ai-tasks`). Opened from the fuel log of a car ([fromVehicleId]) the form
 * starts as a fuel receipt for it.
 */
class ReceiptSubmitStore(
    private val app: HauswartApp,
    private val fromVehicleId: String? = null,
) : Store<ReceiptSubmitState>(ReceiptSubmitState()) {
    private var name = ""
    private var mime = ""
    private var bytes = ByteArray(0)

    /** Names this upload: the same upload sent again returns the task the first one queued. */
    private var key = newIdempotencyKey()

    /** What the key last went out with besides the file: another type, car, reading, fill type or day is another receipt. */
    private var sent: List<Any?>? = null

    init {
        load()
    }

    fun retry() {
        load()
    }

    /** A picked or captured file; [mime] may be empty or null, then the extension of [name] decides. */
    fun pickFile(
        name: String,
        mime: String?,
        bytes: ByteArray,
    ) {
        if (current.saving) return
        val type = fileMime(mime, name)
        this.name = name
        this.mime = type
        this.bytes = bytes
        renewKey()
        val problem =
            when {
                isHeicMime(type, name) -> tr("attach_error_heic")
                type !in UPLOAD_MIME_TYPES -> tr("attach_error_unsupported_type")
                bytes.isEmpty() -> tr("attach_error_empty")
                bytes.size > MAX_UPLOAD_BYTES -> tr("attach_error_too_large")
                else -> null
            }
        val warning =
            if (problem == null && isPdfMime(type) && bytes.size > RECEIPT_PDF_READ_MAX_BYTES) {
                tr("quick_receipt_pdf_too_large", "max" to formatBytes(RECEIPT_PDF_READ_MAX_BYTES))
            } else {
                null
            }
        update {
            it.copy(
                fileName = name,
                fileSizeText = formatBytes(bytes.size.toLong()),
                fileProblem = problem,
                fileWarning = warning,
                fieldErrors = emptyMap(),
                error = null,
                noAnswer = false,
            )
        }
    }

    /** [pickFile] for Swift, which hands the bytes over as Base64 text. */
    fun pickFileEncoded(
        name: String,
        mime: String?,
        base64: String,
    ) {
        pickFile(name, mime, decodeBase64(base64))
    }

    /** A file that is too large to be read at all (the apps check the size a picker states before reading it). */
    fun rejectTooLarge(name: String) {
        if (current.saving) return
        this.name = name
        this.bytes = ByteArray(0)
        update { it.copy(fileName = name, fileSizeText = null, fileProblem = tr("attach_error_too_large"), fileWarning = null) }
    }

    /** Call before reading a file of a known [size]: true, with the problem shown, when the server would not take it. */
    fun rejectIfTooLarge(
        name: String,
        size: Long,
    ): Boolean {
        if (size <= MAX_UPLOAD_BYTES) return false
        rejectTooLarge(name)
        return true
    }

    /** The picked file could not be read. */
    fun rejectUnreadable() {
        if (current.saving) return
        bytes = ByteArray(0)
        update { it.copy(fileName = null, fileSizeText = null, fileProblem = tr("m_attach_cannot_read"), fileWarning = null) }
    }

    fun clearFile() {
        if (current.saving) return
        bytes = ByteArray(0)
        name = ""
        update { it.copy(fileName = null, fileSizeText = null, fileProblem = null, fileWarning = null) }
    }

    /** What the form shows for [form]. */
    fun view(form: ReceiptForm): ReceiptFormView {
        val state = current
        val kind = kindOf(form)
        val car = carOf(form)
        val electric = car?.electric == true
        val kinds =
            if (state.cars.isEmpty()) {
                emptyList()
            } else {
                listOf(
                    CostOption(RECEIPT_KIND_PLAIN, tr("quick_receipt_kind_receipt")),
                    CostOption(RECEIPT_KIND_FUEL, tr(if (electric) "fuel_receipt_kind_charge" else "fuel_receipt_kind")),
                )
            }
        val choose = if (car == null) listOf(CostOption("", tr("fuel_receipt_vehicle_required"))) else emptyList()
        return ReceiptFormView(
            kind = kind,
            fuel = kind == RECEIPT_KIND_FUEL,
            kinds = kinds,
            vehicleId = car?.id.orEmpty(),
            vehicles = choose + state.cars.map { CostOption(it.id, it.name) },
            odometerLabel = tr("vehicle_odometer_value", "unit" to (car?.unit ?: "km")),
            odometerHint = car?.readingHint ?: tr("fuel_receipt_vehicle_first"),
            fullTankLabel = tr(if (electric) "fuel_receipt_full_charge" else "fuel_full_tank"),
            fullTankHint = tr(if (electric) "fuel_receipt_full_charge_hint" else "fuel_full_tank_hint"),
            fuelDate = dateOf(form),
            moreFilled = countFilled(state.books.isNotEmpty() && form.bookId.isNotEmpty(), form.note.isNotBlank()),
            moreInvalid = anyErrorIn(state.fieldErrors, FUEL_RECEIPT_MORE_FIELDS),
        )
    }

    /** The person switched between a receipt and a fuel receipt: what was wrong with the other form goes. */
    fun kindChanged() {
        if (current.saving) return
        update { it.copy(fieldErrors = emptyMap(), error = null, noAnswer = false) }
    }

    fun submit(form: ReceiptForm) {
        if (current.saving) return
        val errors = mutableMapOf<String, String>()
        if (bytes.isEmpty() || current.fileName == null) {
            errors["file"] = current.fileProblem ?: tr("quick_receipt_required")
        } else if (current.fileProblem != null) {
            errors["file"] = current.fileProblem.orEmpty()
        }
        if (form.note.trim().length > RECEIPT_NOTE_MAX) errors["note"] = tr("field_too_long", "max" to RECEIPT_NOTE_MAX)
        val isFuel = kindOf(form) == RECEIPT_KIND_FUEL
        val car = if (isFuel) carOf(form) else null
        val fuel = if (isFuel) fuelOf(form, car, errors) else null
        if (errors.isNotEmpty()) {
            update { it.copy(fieldErrors = errors, error = if (isFuel) tr("form_check_fields") else null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap(), noAnswer = false) }
        // What is sent is what was picked now: the screen may pick or remove a file while the send is on its way.
        val sendName = name
        val sendMime = mime
        val sendBytes = bytes
        val assetId = car?.id ?: form.assetId
        val identity = listOf(isFuel, car?.id, fuel?.odometer, fuel?.fullTank, fuel?.date)
        if (sent != null && sent != identity) key = newIdempotencyKey()
        sent = identity
        val sendKey = key
        val note = form.note.trim()
        // In the app's scope: leaving the screen must not cancel the upload.
        launchIn(app.background, { e -> failed(e, fuel) }) {
            // Written to the device first and sent from there (see Outbox.submitReceipt); the same key makes a repeat queue it once.
            val outcome = app.outbox.submitReceipt(sendName, sendMime, sendBytes, note, form.bookId, assetId, sendKey, fuel)
            val taskId =
                when (outcome) {
                    is Submitted.Sent -> outcome.id
                    Submitted.Queued -> {
                        if (key == sendKey) renewKey()
                        update { it.copy(saving = false, queued = true) }
                        return@launchIn
                    }
                    is Submitted.Refused -> {
                        app.outbox.discard(outcome.itemId)
                        throw outcome.error
                    }
                    Submitted.Full -> {
                        update { it.copy(saving = false, error = tr("m_outbox_full")) }
                        return@launchIn
                    }
                    Submitted.FullBytes -> {
                        update { it.copy(saving = false, error = tr("m_outbox_full_bytes")) }
                        return@launchIn
                    }
                    Submitted.NotKept ->
                        uploadReceipt(app, sendName, sendMime, sendBytes, note, form.bookId, assetId, sendKey, fuel).id
                }
            if (key == sendKey) renewKey()
            update { it.copy(saving = false, createdId = taskId, sentText = sentTextOf(fuel)) }
            app.changedAt("costs/all", "costs")
        }
    }

    private fun renewKey() {
        key = newIdempotencyKey()
        sent = null
    }

    private fun kindOf(form: ReceiptForm): String {
        if (current.cars.isEmpty()) return RECEIPT_KIND_PLAIN
        return form.kind.ifEmpty { if (fromVehicleId != null) RECEIPT_KIND_FUEL else RECEIPT_KIND_PLAIN }
    }

    /** The chosen car, else the one the screen was opened from, else the only one. */
    private fun carOf(form: ReceiptForm): ReceiptCar? {
        val wanted = form.vehicleId.ifEmpty { fromVehicleId.orEmpty() }
        return current.cars.firstOrNull { it.id == wanted } ?: current.cars.singleOrNull()
    }

    private fun dateOf(form: ReceiptForm): String = form.fuelDate.ifEmpty { app.household.today() }

    /** The fields of a fuel receipt as they are sent; null, with the reasons in [errors], when something is missing or wrong. */
    private fun fuelOf(
        form: ReceiptForm,
        car: ReceiptCar?,
        errors: MutableMap<String, String>,
    ): ReceiptFuel? {
        if (car == null) errors["assetId"] = tr("fuel_receipt_vehicle_required")
        val typed = parseOdometer(form.odometer, VEHICLE_MAX_ODOMETER)
        val odometer = typed.value?.let(::receiptReading)
        if (typed.valid && typed.value == null) {
            errors["odometer"] = tr("m_field_required")
        } else if (odometer == null) {
            errors["odometer"] = tr("vehicle_odometer_invalid", "max" to formatNumber(VEHICLE_MAX_ODOMETER))
        }
        val date = dateOf(form)
        if (!Dates.isValid(date)) {
            errors["fuelDate"] = tr("field_invalid_date")
        } else if (date > app.household.today()) {
            errors["fuelDate"] = tr("vehicle_odometer_date_future")
        }
        if (car == null || odometer == null) return null
        return ReceiptFuel(odometer, form.fullTank, date, car.unit, car.name, car.electric)
    }

    private fun sentTextOf(fuel: ReceiptFuel?): String =
        tr(
            when {
                fuel == null -> "quick_receipt_sent_toast"
                fuel.electric -> "fuel_receipt_sent_toast_charge"
                else -> "fuel_receipt_sent_toast"
            },
        )

    /** Takes the queued receipt back (deletes the task). */
    fun undo() {
        val id = current.createdId ?: return
        launch({ e -> update { it.copy(error = e.message) } }) {
            app.api.aiTasks.aiTasksDelete(id)
            update { it.copy(createdId = null, undone = true) }
            app.changedAt("costs/all", "costs")
        }
    }

    /** Ready for another receipt. */
    fun reset() {
        bytes = ByteArray(0)
        name = ""
        renewKey()
        update {
            it.copy(
                fileName = null,
                fileSizeText = null,
                fileProblem = null,
                fileWarning = null,
                createdId = null,
                queued = false,
                undone = false,
                error = null,
                fieldErrors = emptyMap(),
            )
        }
    }

    private fun failed(
        e: UiError,
        fuel: ReceiptFuel?,
    ) {
        val refusal = if (fuel == null) null else odometerRefusalOf(e.code, e.details)?.takeIf { it.field == "odometer" }
        val fields =
            if (fuel != null && refusal != null) {
                // There is no "save anyway" for a receipt: the English words of the server, which name one, are never shown.
                val older = refusal.code == "lower_than_previous"
                val dayHint = tr(if (older) "fuel_receipt_day_older" else "fuel_receipt_day_newer")
                mapOf("odometer" to odometerRefusalText(refusal, fuel.unit, canForce = false) + " " + dayHint)
            } else {
                e.fields.mapValues { (name, message) -> receiptFieldText(name, fuel != null) ?: message }
            }
        val named = refusal != null || e.fields.keys.any { receiptFieldText(it, fuel != null) != null }
        val text =
            when {
                e.isNetwork -> tr("quick_error_network_receipt")
                e.code == "conflict" && e.detailCode == "idempotency_key_reused" -> {
                    renewKey()
                    tr("quick_error_key_used_receipt")
                }
                else -> receiptErrorText(e) ?: if (named) tr("form_check_fields") else e.message
            }
        update { it.copy(saving = false, error = text, fieldErrors = fields, noAnswer = e.isNetwork) }
    }

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val reads = app.reads()
            val (books, assets, offered) =
                coroutineScope {
                    val bookList = async { reads.read(CostKeys.BOOKS_OPEN) { fetchOpenBooks(app) } }
                    val assetList = async { reads.read(InventoryKeys.ASSETS) { fetchAllAssets(app) } }
                    val fuelReceipts = async { app.household.supports(FEATURE_FUEL_RECEIPTS) && householdRead() }
                    Triple(bookList.await(), assetList.await(), fuelReceipts.await())
                }
            val cars = if (offered) carsOf(reads, assets) else emptyList()
            val open = openOrdinaryBooks(books)
            update {
                it.copy(
                    loading = false,
                    books =
                        if (open.size >
                            1
                        ) {
                            listOf(CostOption("", tr("quick_receipt_book_open"))) + open.map { b -> CostOption(b.id, b.name) }
                        } else {
                            emptyList()
                        },
                    assets =
                        listOf(CostOption("", tr("cost_no_asset"))) +
                            assets.map { a -> CostOption(a.id, if (a.roomName != null) "${a.name} (${a.roomName})" else a.name) },
                    cars = cars,
                    offlineText = reads.hint(),
                )
            }
        }
    }

    /** The day of a fuel receipt is the household's: without the household none is offered. */
    private suspend fun householdRead(): Boolean =
        try {
            app.household.get()
            true
        } catch (e: ApiException) {
            if (!e.isUnreachable) throw e
            false
        }

    private suspend fun carsOf(
        reads: OfflineReads,
        assets: List<Asset>,
    ): List<ReceiptCar> =
        coroutineScope {
            assets
                .filter { it.kind == "vehicle" && it.archivedAt == null }
                .map { async { carFrom(reads, it) } }
                .awaitAll()
        }

    /**
     * The car with what its details say. When they cannot be had, what its row of the asset list holds stands in: a car that
     * cannot be read must not keep anybody from sending a receipt.
     */
    private suspend fun carFrom(
        reads: OfflineReads,
        asset: Asset,
    ): ReceiptCar {
        val details =
            try {
                reads.vehicle(app, asset.id)
            } catch (e: ApiException) {
                null
            }
        val latest = if (details != null) details.odometer else asset.vehicle?.odometer
        return ReceiptCar(
            id = asset.id,
            name = asset.name,
            unit = details?.odometerUnit ?: latest?.unit ?: "km",
            electric = hasBattery(details?.fuelType),
            readingHint =
                if (latest != null) {
                    tr(
                        "vehicle_odometer_latest",
                        "value" to odometerText(latest.value, latest.unit),
                        "date" to Dates.format(latest.date),
                    )
                } else {
                    tr("vehicle_odometer_none_hint")
                },
        )
    }
}

/** A reading as `POST /ai-tasks` takes it (digits, at most six behind a point, never an exponent); null when it cannot be said so. */
private fun receiptReading(value: Double): String? {
    val millionths = (value * MILLIONTHS).roundToLong()
    if (millionths / MILLIONTHS.toDouble() != value) return null
    val fraction = (millionths % MILLIONTHS).toString().padStart(6, '0').trimEnd('0')
    val whole = (millionths / MILLIONTHS).toString()
    return if (fraction.isEmpty()) whole else "$whole.$fraction"
}
