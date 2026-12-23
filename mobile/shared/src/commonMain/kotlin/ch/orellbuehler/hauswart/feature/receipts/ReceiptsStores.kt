package ch.orellbuehler.hauswart.feature.receipts

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.UploadFile
import ch.orellbuehler.hauswart.api.generated.AiTask
import ch.orellbuehler.hauswart.api.generated.AiTasksDismissRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.core.formatNumber
import ch.orellbuehler.hauswart.feature.attachments.OpenedAttachment
import ch.orellbuehler.hauswart.feature.dashboard.TONE_DUE
import ch.orellbuehler.hauswart.feature.dashboard.TONE_MUTED
import ch.orellbuehler.hauswart.feature.dashboard.TONE_OK
import ch.orellbuehler.hauswart.feature.files.FilePayload
import ch.orellbuehler.hauswart.feature.files.ThumbnailCache
import ch.orellbuehler.hauswart.feature.files.isImageMime
import ch.orellbuehler.hauswart.feature.garage.hasBattery
import ch.orellbuehler.hauswart.feature.vehicles.VEHICLE_MAX_ODOMETER
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.feature.vehicles.vehicle
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable

const val RECEIPT_NOTE_MAX = 1000
const val RECEIPT_REASON_MAX = 500

/** Tasks per page of the history; "load more" fetches the next. */
const val RECEIPTS_PAGE_SIZE = 30L

val RECEIPT_VIEWS: List<String> = listOf("all", "pending", "done", "dismissed")

/**
 * What a fuel receipt adds to a receipt. [odometer] (as the server takes it), [fullTank] and [date] are sent; the rest says what
 * it was while it waits in the outbox.
 */
@Serializable
internal data class ReceiptFuel(
    val odometer: String,
    val fullTank: Boolean,
    /** `YYYY-MM-DD`, always sent: a receipt may leave the device days later. */
    val date: String,
    val unit: String = "km",
    val vehicleName: String = "",
    val electric: Boolean = false,
)

/** `POST /ai-tasks`: the generated client leaves multipart out, so the upload is written by hand. */
internal suspend fun uploadReceipt(
    app: HauswartApp,
    fileName: String,
    mime: String,
    bytes: ByteArray,
    note: String?,
    bookId: String?,
    assetId: String?,
    idempotencyKey: String?,
    fuel: ReceiptFuel? = null,
): AiTask = postReceipt(app, fileName, mime, bytes, note, bookId, assetId, idempotencyKey, fuel, AiTask.serializer())

/** [uploadReceipt] with the answer read as [response]: the outbox only needs to know that the server took the receipt. */
internal suspend fun <R> postReceipt(
    app: HauswartApp,
    fileName: String,
    mime: String,
    bytes: ByteArray,
    note: String?,
    bookId: String?,
    assetId: String?,
    idempotencyKey: String?,
    fuel: ReceiptFuel?,
    response: KSerializer<R>,
): R =
    app.http.multipart(
        path = "/api/v1/ai-tasks",
        fields =
            listOf(
                // A plain receipt sends none of the fuel fields: a server from before them refuses a field it does not know.
                "kind" to fuel?.let { RECEIPT_KIND_FUEL },
                "note" to note?.takeIf { it.isNotBlank() },
                "bookId" to bookId?.takeIf { it.isNotEmpty() },
                "assetId" to assetId?.takeIf { it.isNotEmpty() },
                "odometer" to fuel?.odometer,
                "fullTank" to fuel?.fullTank?.toString(),
                "fuelDate" to fuel?.date,
                "idempotencyKey" to idempotencyKey,
            ),
        file = UploadFile("file", fileName, mime, bytes),
        response = response,
    )

/** What the server's refusal of a receipt upload means in words, or null when it names nothing the person can act on. */
internal fun receiptErrorText(e: UiError): String? =
    when (e.detailCode) {
        "empty" -> tr("attach_error_empty")
        "too_large" -> tr("attach_error_too_large")
        "unsupported_type" -> tr("attach_error_unsupported_type")
        "unsupported_heic" -> tr("attach_error_heic")
        "corrupt_image" -> tr("attach_error_corrupt")
        "image_too_large" -> tr("attach_error_image_too_large")
        else -> null
    }

/** A field of a receipt the server refused, in the app's language (`receiptTaskErrors` of the web); null for one without words of its own. */
internal fun receiptFieldText(
    field: String,
    fuel: Boolean,
): String? =
    when (field) {
        "assetId" -> tr(if (fuel) "fuel_receipt_vehicle_gone" else "quick_receipt_device_gone")
        "bookId" -> tr("quick_receipt_book_closed")
        "fuelDate" -> tr("vehicle_odometer_date_future")
        "odometer" -> tr("vehicle_odometer_invalid", "max" to formatNumber(VEHICLE_MAX_ODOMETER))
        else -> null
    }

fun receiptViewLabel(view: String): String =
    when (view) {
        "pending" -> tr("receipts_status_pending")
        "done" -> tr("receipts_status_done")
        "dismissed" -> tr("receipts_status_dismissed")
        else -> tr("receipts_filter_all")
    }

fun receiptStatusLabel(status: String): String =
    when (status) {
        "pending" -> tr("receipts_status_pending")
        "done" -> tr("receipts_status_done")
        "dismissed" -> tr("receipts_status_dismissed")
        else -> status
    }

private fun statusTone(status: String): String =
    when (status) {
        "pending" -> TONE_DUE
        "done" -> TONE_OK
        else -> TONE_MUTED
    }

private fun viaLabel(via: String?): String? =
    when (via) {
        null -> null
        "session" -> tr("receipts_via_session")
        "mcp" -> tr("receipts_via_mcp")
        "ha" -> tr("receipts_via_ha")
        else -> tr("receipts_via_api")
    }

/** The status filter of a link (`pending`...), or `all`. */
fun receiptViewOf(status: String?): String = if (status in RECEIPT_VIEWS) status.orEmpty() else "all"

/** Everything that waits first, then the page as it comes; each task once. */
internal fun mergePendingFirst(
    pending: List<AiTask>,
    page: List<AiTask>,
): List<AiTask> {
    val ids = pending.map { it.id }.toSet()
    return pending + page.filter { it.id !in ids }
}

internal fun appendTasks(
    shown: List<AiTask>,
    more: List<AiTask>,
): List<AiTask> {
    val ids = shown.map { it.id }.toSet()
    return shown + more.filter { it.id !in ids }
}

/** An entry a receipt became. */
data class ReceiptCostView(
    val id: String,
    val title: String,
    val date: String,
    val amount: String,
    val reviewNeeded: Boolean,
)

/** One receipt of the queue, ready to show. */
data class ReceiptRowView(
    val id: String,
    /** `pending`, `done` or `dismissed`. */
    val status: String,
    val statusLabel: String,
    val statusTone: String,
    val createdText: String,
    val byText: String,
    val note: String?,
    /** "Tankbeleg" or "Ladebeleg"; null for a plain receipt. */
    val kindLabel: String?,
    /** The car and the reading of a fuel receipt: "Kombi · 45'200 km"; the car may be deleted since. */
    val fuelCar: String?,
    /** Its day and how full: "Datum: 02.11.2026 · Voll getankt". */
    val fuelFill: String?,
    /** Book and device hints (the car of a fuel receipt is in [fuelCar]). */
    val hints: String?,
    /** "Wird gerade bearbeitet von ...". */
    val claimText: String?,
    val hasFile: Boolean,
    val isImage: Boolean,
    /** A preview can be fetched (a picture). */
    val hasThumb: Boolean,
    val costs: List<ReceiptCostView>,
    val resultTitle: String?,
    val resultGone: String?,
    val resultNote: String?,
    /** Who closed it, when and how. */
    val closedLine: String?,
    val dismissReason: String?,
    val canDismiss: Boolean,
    val canDelete: Boolean,
    val deleteText: String,
)

data class ReceiptsState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val view: String = "all",
    val views: List<ReceiptViewOption> = emptyList(),
    val pendingCount: Int = 0,
    val rows: List<ReceiptRowView> = emptyList(),
    val countText: String = "",
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val moreError: UiError? = null,
    val emptyTitle: String = "",
    val emptyBody: String = "",
    /** Thumbnail counter: changes when a picture arrived. */
    val thumbs: Int = 0,
    val busyId: String? = null,
    val actionError: UiError? = null,
    /** What the last dismiss or delete said, shown once. */
    val notice: String? = null,
    /** The file the person asked to see; the screen shows it and calls [ReceiptsStore.clearOpened]. */
    val opened: OpenedAttachment? = null,
    val opening: String? = null,
)

data class ReceiptViewOption(
    val value: String,
    val label: String,
    val badge: String?,
)

/** The receipt queue: open receipts first, the history 30 at a time. */
class ReceiptsStore(
    private val app: HauswartApp,
    initialStatus: String?,
) : Store<ReceiptsState>(ReceiptsState(view = receiptViewOf(initialStatus))) {
    private var tasks: List<AiTask> = emptyList()
    private var cursor: String? = null

    /** Which cars of the fuel receipts are charged, asked once per car. */
    private var electric: Map<String, Boolean> = emptyMap()
    private val thumbnails =
        ThumbnailCache(
            scope = scope,
            parallel = 3,
            changes = app.changes,
            fetch = { id ->
                val task = tasks.first { it.id == id }
                val attachment = task.attachment
                if (attachment?.thumbUrl != null) {
                    app.api.attachments
                        .attachmentsThumb(attachment.id)
                        .bytes
                } else {
                    app.api.aiTasks
                        .aiTasksPreview(id)
                        .bytes
                }
            },
            changed = { update { it.copy(thumbs = it.thumbs + 1) } },
        )

    init {
        onChange(app, "costs") { load() }
        load()
    }

    fun refresh() {
        load()
    }

    fun selectView(view: String) {
        if (view !in RECEIPT_VIEWS || view == current.view) return
        update { it.copy(view = view, rows = emptyList(), loading = true) }
        load()
    }

    fun thumbnail(id: String): ByteArray? = thumbnails.get(id)

    fun thumbnailBase64(id: String): String? = thumbnails.get(id)?.let { FilePayload(id, "image/webp", it).base64() }

    fun requestThumbnail(id: String) {
        thumbnails.request(id)
    }

    fun loadMore() {
        val next = cursor ?: return
        if (current.loadingMore) return
        update { it.copy(loadingMore = true, moreError = null) }
        launch({ e -> update { it.copy(loadingMore = false, moreError = e) } }) {
            val status = statusOf(current.view)
            val page = app.api.aiTasks.aiTasksList(cursor = next, limit = RECEIPTS_PAGE_SIZE, status = status)
            tasks = appendTasks(tasks, page.items)
            cursor = page.nextCursor
            lookUpCars()
            show()
            update { it.copy(loadingMore = false) }
        }
    }

    /** Closes a waiting receipt without booking anything; [reason] is optional. */
    fun dismiss(
        id: String,
        reason: String,
    ): Boolean {
        val text = reason.trim()
        if (text.length > RECEIPT_REASON_MAX) {
            update { it.copy(actionError = UiError(tr("field_too_long", "max" to RECEIPT_REASON_MAX), "invalid_request")) }
            return false
        }
        if (current.busyId != null) return false
        update { it.copy(busyId = id, actionError = null) }
        launch({ e ->
            val conflict = e.code == "conflict"
            update { it.copy(busyId = null, actionError = if (conflict) UiError(tr("receipts_conflict"), e.code) else e) }
            if (conflict) load()
        }) {
            app.api.aiTasks.aiTasksDismiss(id, AiTasksDismissRequest(reason = text.ifEmpty { null }))
            update { it.copy(busyId = null, notice = tr("receipts_dismissed_toast")) }
            app.changedAt("costs/all", "costs")
        }
        return true
    }

    fun delete(id: String) {
        if (current.busyId != null) return
        update { it.copy(busyId = id, actionError = null) }
        launch({ e -> update { it.copy(busyId = null, actionError = e) } }) {
            app.api.aiTasks.aiTasksDelete(id)
            update { it.copy(busyId = null, notice = tr("receipts_deleted_toast")) }
            app.changedAt("costs/all", "costs")
        }
    }

    /** Fetches the file of receipt [id] to show it (a picture in the viewer, a PDF in the system viewer). */
    fun open(id: String) {
        val attachment = tasks.firstOrNull { it.id == id }?.attachment ?: return
        if (current.opening != null) return
        update { it.copy(opening = id, actionError = null) }
        launch({ e -> update { it.copy(opening = null, actionError = e) } }) {
            val body = app.api.attachments.attachmentsContent(attachment.id)
            val mime = attachment.mime.ifEmpty { body.contentType.orEmpty() }
            update {
                it.copy(
                    opening = null,
                    opened = OpenedAttachment(attachment.id, FilePayload(attachment.filename, mime, body.bytes), false),
                )
            }
        }
    }

    fun clearOpened() {
        update { it.copy(opened = null) }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    fun dismissNotice() {
        update { it.copy(notice = null) }
    }

    private fun statusOf(view: String): String? = if (view == "all") null else view

    private fun load() {
        update { it.copy(loading = tasks.isEmpty() || it.rows.isEmpty(), error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val view = current.view
            val status = statusOf(view)
            val pendingCount =
                app.api.aiTasks
                    .aiTasksCount(status = "pending")
                    .count
                    .toInt()
            val page = app.api.aiTasks.aiTasksList(limit = RECEIPTS_PAGE_SIZE, status = status)
            tasks =
                if (view == "all") {
                    val pending =
                        fetchAll { c ->
                            val p = app.api.aiTasks.aiTasksList(cursor = c, limit = 100, status = "pending")
                            p.items to p.nextCursor
                        }
                    mergePendingFirst(pending, page.items)
                } else {
                    page.items
                }
            cursor = page.nextCursor
            lookUpCars()
            update { it.copy(pendingCount = pendingCount) }
            show()
            update { it.copy(loading = false) }
        }
    }

    private suspend fun lookUpCars() {
        val ids =
            tasks
                .filter { it.kind == RECEIPT_KIND_FUEL }
                .mapNotNull { it.assetId }
                .distinct()
                .filter { it !in electric }
        if (ids.isEmpty()) return
        val reads = app.reads()
        ids.forEach { id ->
            try {
                electric = electric + (id to hasBattery(reads.vehicle(app, id).fuelType))
            } catch (e: ApiException) {
                // Not kept: the receipt reads as one of a fuelled car until the next load can ask.
            }
        }
    }

    private fun show() {
        val zone = app.household.timezone
        val me = app.session.user
        val views =
            RECEIPT_VIEWS.map { v ->
                ReceiptViewOption(
                    v,
                    receiptViewLabel(v),
                    if (v == "pending" &&
                        current.pendingCount > 0
                    ) {
                        current.pendingCount.toString()
                    } else {
                        null
                    },
                )
            }
        val view = current.view
        val rows = tasks.map { rowOf(it, zone, me?.id, me?.role == "admin") }
        update {
            it.copy(
                views = views,
                rows = rows,
                hasMore = cursor != null,
                countText = tr("receipts_count", "count" to rows.size) + if (cursor != null) "+" else "",
                emptyTitle =
                    tr(
                        when (view) {
                            "pending" -> "receipts_empty_pending_title"
                            "done" -> "receipts_empty_done_title"
                            "dismissed" -> "receipts_empty_dismissed_title"
                            else -> "receipts_empty_title"
                        },
                    ),
                emptyBody =
                    tr(
                        when (view) {
                            "all" -> "receipts_empty_body"
                            "pending" -> "receipts_empty_pending_body"
                            else -> "receipts_empty_filtered_body"
                        },
                    ),
            )
        }
    }

    private fun rowOf(
        task: AiTask,
        zone: String,
        meId: String?,
        admin: Boolean,
    ): ReceiptRowView {
        val attachment = task.attachment
        val isImage = attachment != null && isImageMime(attachment.mime)
        val costs =
            task.result?.costs.orEmpty().map {
                ReceiptCostView(it.id, it.title, Dates.format(it.date), Money.format(it.amountMinor, it.currency), it.reviewNeeded)
            }
        val isFuel = task.kind == RECEIPT_KIND_FUEL
        val charged = task.assetId?.let { electric[it] } == true
        val fuel = if (isFuel) task.fuel else null
        val hints =
            listOfNotNull(
                task.bookName?.let { tr("receipts_hint_book", "name" to it) },
                task.assetName?.takeUnless { isFuel }?.let { tr("receipts_hint_asset", "name" to it) },
            ).joinToString(" · ")
        // A fill that was free makes no cost entry, so an empty result of one is nothing that got lost.
        val freeFill = task.result?.let { it.createdCostIds.isEmpty() && it.createdFuelLogIds.isNotEmpty() } == true
        val closer = task.completedByName?.let { tr("receipts_closed_by", "name" to it) }
        val closedAt = task.completedAt?.let { Dates.dateTime(it, zone) }
        return ReceiptRowView(
            id = task.id,
            status = task.status,
            statusLabel = receiptStatusLabel(task.status),
            statusTone = statusTone(task.status),
            createdText = Dates.dateTime(task.createdAt, zone),
            byText = task.createdByName?.let { tr("receipts_by", "name" to it) } ?: tr("receipts_by_unknown"),
            note = task.note?.takeIf { it.isNotBlank() },
            kindLabel = if (isFuel) tr(if (charged) "fuel_receipt_kind_charge" else "fuel_receipt_kind") else null,
            fuelCar =
                if (isFuel) {
                    listOfNotNull(
                        task.assetName ?: tr("receipts_fuel_car_gone"),
                        fuel?.let { odometerText(it.odometer, it.odometerUnit) },
                    ).joinToString(" · ")
                } else {
                    null
                },
            fuelFill = fuel?.let { tr("receipts_fuel_date", "date" to Dates.format(it.date)) + " · " + fillText(it.fullTank, charged) },
            hints = hints.ifEmpty { null },
            claimText = if (task.status == "pending") task.claim?.let { tr("receipts_claimed", "name" to (it.byName ?: "…")) } else null,
            hasFile = attachment != null,
            isImage = isImage,
            hasThumb = isImage,
            costs = costs,
            resultTitle = if (task.status == "done" && task.result != null) tr("receipts_result_title") else null,
            resultGone =
                if (task.status == "done" && task.result != null && costs.isEmpty()) {
                    tr(if (freeFill) "receipts_fuel_no_cost" else "receipts_result_gone")
                } else {
                    null
                },
            resultNote =
                task.result
                    ?.note
                    ?.takeIf { it.isNotBlank() }
                    ?.let { tr("receipts_result_note") + ": " + it },
            closedLine =
                if (task.status ==
                    "pending"
                ) {
                    null
                } else {
                    listOfNotNull(closer, closedAt, viaLabel(task.completedVia)).joinToString(" · ").ifEmpty { null }
                },
            dismissReason =
                if (task.status ==
                    "dismissed"
                ) {
                    task.dismissReason?.let { tr("receipts_dismissed_reason", "reason" to it) }
                } else {
                    null
                },
            canDismiss = task.status == "pending",
            canDelete = admin || (meId != null && task.createdByUserId == meId),
            deleteText = tr(if (task.status == "done") "receipts_delete_description_done" else "receipts_delete_description"),
        )
    }
}

private fun fillText(
    full: Boolean,
    charged: Boolean,
): String =
    tr(
        when {
            charged && full -> "fuel_receipt_full_charge"
            charged -> "fuel_receipt_partial_charge"
            full -> "fuel_full_tank"
            else -> "fuel_partial"
        },
    )
