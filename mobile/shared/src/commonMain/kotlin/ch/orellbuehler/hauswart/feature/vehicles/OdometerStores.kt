package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.OdometerCreateRequest
import ch.orellbuehler.hauswart.api.generated.OdometerReading
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.formatNumber
import ch.orellbuehler.hauswart.feature.outbox.hintsFor
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.feature.tasks.parseOdometer
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.coroutines.launch

const val ODOMETER_NOTE_MAX = 500

/** What the record dialog holds, as typed. */
data class OdometerForm(
    val value: String = "",
    val date: String = "",
    val note: String = "",
)

data class OdometerRecordState(
    val loading: Boolean = false,
    val loadError: UiError? = null,
    val unit: String = "km",
    val today: String = "",
    /** The reference under the field: the latest reading, or why a first one helps. */
    val hint: String = "",
    /** The values the dialog starts with; null until the vehicle is loaded. */
    val initial: OdometerForm? = null,
    val saving: Boolean = false,
    val error: UiError? = null,
    val fieldErrors: Map<String, String> = emptyMap(),
    /** The server refused exactly this entry as lower or higher than a neighbour; sending it again forces it. */
    val refusedFor: OdometerForm? = null,
    /** The long explanation of a refusal, shown above the form. */
    val refusalText: String? = null,
    /** Set once the reading is saved: the text for the toast; the dialog closes. */
    val savedText: String? = null,
    /** The reading was kept on the device (no server): the dialog closes and the screen says it is waiting. */
    val queued: Boolean = false,
    /** "Offline. Stand: ..." while the latest reading shown is the copy on the device, else null. */
    val offlineText: String? = null,
)

/**
 * The dialog that records an odometer reading of a vehicle. Call [reset] when it opens: it loads the vehicle's
 * unit and latest reading and starts a new form.
 */
class OdometerRecordStore(
    private val app: HauswartApp,
    private val assetId: String,
) : Store<OdometerRecordState>(OdometerRecordState()) {
    fun reset() {
        update { OdometerRecordState(loading = true) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val reads = app.reads()
            val vehicle = reads.vehicle(app, assetId)
            app.household.get()
            val today = app.household.today()
            val latest = vehicle.odometer
            val hint =
                if (latest != null) {
                    tr(
                        "vehicle_odometer_latest",
                        "value" to odometerText(latest.value, latest.unit),
                        "date" to Dates.format(latest.date),
                    )
                } else {
                    tr("vehicle_odometer_none_hint")
                }
            update {
                it.copy(
                    loading = false,
                    unit = vehicle.odometerUnit,
                    today = today,
                    hint = hint,
                    offlineText = reads.hint(),
                    initial = OdometerForm(date = today),
                )
            }
        }
    }

    /** True when saving [form] sends `force`: the person has seen the warning for exactly this entry. */
    fun isForced(form: OdometerForm): Boolean = current.refusedFor == form

    fun save(form: OdometerForm) {
        val s = current
        if (s.saving || s.initial == null) return
        val errors = mutableMapOf<String, String>()
        val input = parseOdometer(form.value, VEHICLE_MAX_ODOMETER)
        if (!input.valid) {
            errors["value"] = tr("vehicle_odometer_invalid", "max" to formatNumber(VEHICLE_MAX_ODOMETER))
        } else if (input.value == null) {
            errors["value"] = tr("m_field_required")
        }
        if (form.date.isEmpty()) {
            errors["date"] = tr("m_field_required")
        } else if (!Dates.isValid(form.date)) {
            errors["date"] = tr("field_invalid_date")
        } else if (form.date > s.today) {
            errors["date"] = tr("vehicle_odometer_date_future")
        }
        if (form.note.trim().length > ODOMETER_NOTE_MAX) errors["note"] = tr("field_too_long", "max" to ODOMETER_NOTE_MAX)
        val reading = input.value
        if (errors.isNotEmpty() || reading == null) {
            update { it.copy(fieldErrors = errors, error = UiError(tr("form_check_fields"), "invalid_request")) }
            return
        }
        val force = isForced(form)
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        launch({ e ->
            update {
                it.copy(
                    saving = false,
                    error = if (e.fields.isEmpty()) e else UiError(tr("form_check_fields"), e.code),
                    fieldErrors = e.fields,
                )
            }
        }) {
            try {
                val body =
                    OdometerCreateRequest(
                        date = form.date,
                        value = reading,
                        note = form.note.trim().ifEmpty { null },
                        force = if (force) true else null,
                    )
                // a forced reading is the person's answer to a refusal they have seen: it needs the server and is never kept
                val delivery =
                    if (force) {
                        val saved = app.api.vehicles.odometerCreate(assetId, body)
                        app.changedAt("assets/$assetId", *ODOMETER_TOPICS)
                        Delivery.Sent(saved)
                    } else {
                        val label =
                            OutboxLabel(
                                "m_outbox_label_odometer",
                                mapOf("name" to assetNameOf(app, assetId), "value" to odometerText(reading, s.unit), "unit" to s.unit),
                            )
                        val request =
                            requestOf(
                                "/api/v1/assets/${ApiHttp.segment(assetId)}/odometer",
                                OdometerCreateRequest.serializer(),
                                body,
                                ODOMETER_TOPICS.toList(),
                                label,
                                "assets/$assetId",
                            )
                        sendOrQueue(app, request, OdometerReading.serializer()) { app.api.vehicles.odometerCreate(assetId, body) }
                    }
                when (delivery) {
                    is Delivery.Sent ->
                        update {
                            it.copy(
                                saving = false,
                                refusedFor = null,
                                refusalText = null,
                                savedText = tr("vehicle_odometer_saved_toast", "value" to odometerText(delivery.value.value, s.unit)),
                            )
                        }
                    Delivery.Queued -> update { it.copy(saving = false, refusedFor = null, refusalText = null, queued = true) }
                }
            } catch (e: ApiException) {
                val refusal = odometerRefusalOf(e)?.takeIf { it.field == "value" } ?: throw e
                update {
                    it.copy(
                        saving = false,
                        refusedFor = form,
                        refusalText = odometerRefusalText(refusal, s.unit, canForce = true),
                        fieldErrors = mapOf("value" to odometerRefusalShort(refusal)),
                        error = null,
                    )
                }
            }
        }
    }

    fun ackSaved() {
        update { it.copy(savedText = null, queued = false) }
    }
}

private val ODOMETER_TOPICS = arrayOf("vehicles", "tasks", "assets")

/** One reading of the history. */
data class OdometerLine(
    val id: String,
    val dateText: String,
    val valueText: String,
    /** Where the reading came from; null for one typed in by hand. */
    val sourceLabel: String?,
    val note: String?,
    val deleteLabel: String,
    val confirmText: String,
)

data class OdometerState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val unit: String = "km",
    val lines: List<OdometerLine> = emptyList(),
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val deleting: Boolean = false,
    /** A failed delete; the list stays. */
    val actionError: UiError? = null,
    val notice: String? = null,
    /** "Offline. Stand: ..." while the history is the copy on the device, else null; further pages and deleting need the server. */
    val offlineText: String? = null,
    /** "Wartet auf den Versand" while a reading of the vehicle waits in the outbox. */
    val waitingText: String? = null,
    /** A reading of the vehicle was refused by the server and is still in the outbox (with the reason). */
    val refusedText: String? = null,
)

/** The odometer history of a vehicle, newest first, with delete. */
class OdometerStore(
    private val app: HauswartApp,
    private val assetId: String,
) : Store<OdometerState>(OdometerState()) {
    private var readings: List<OdometerReading> = emptyList()
    private var cursor: String? = null

    init {
        onChange(app, "vehicles") { load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect {
                val (waiting, refused) = hintsFor(app, "assets/$assetId")
                update { s -> s.copy(waitingText = waiting, refusedText = refused) }
            }
        }
    }

    fun refresh() {
        load()
    }

    private fun line(
        reading: OdometerReading,
        unit: String,
    ): OdometerLine {
        val value = odometerText(reading.value, unit)
        val date = Dates.format(reading.date)
        return OdometerLine(
            id = reading.id,
            dateText = date,
            valueText = value,
            sourceLabel = if (reading.source == "manual") null else odometerSourceLabel(reading.source),
            note = reading.note?.takeIf { it.isNotBlank() },
            deleteLabel = tr("vehicle_history_delete_aria", "value" to value, "date" to date),
            confirmText = tr("vehicle_history_delete_description", "value" to value, "date" to date),
        )
    }

    private fun show(unit: String) {
        update { it.copy(unit = unit, lines = readings.map { r -> line(r, unit) }, hasMore = cursor != null) }
    }

    private fun load() {
        update { it.copy(loading = it.lines.isEmpty(), error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val reads = app.reads()
            val vehicle = reads.vehicle(app, assetId)
            val page = reads.odometerPage(app, assetId)
            readings = page.items
            // the copy holds the first page only: "more" is not offered (and no cursor kept) while the screen shows the copy
            cursor = if (reads.hint() == null) page.nextCursor else null
            show(vehicle.odometerUnit)
            update { it.copy(loading = false, offlineText = reads.hint()) }
        }
    }

    fun loadMore() {
        val next = cursor ?: return
        if (current.loadingMore) return
        update { it.copy(loadingMore = true) }
        launch({ e -> update { it.copy(loadingMore = false, actionError = e) } }) {
            val page = app.api.vehicles.odometerList(assetId, cursor = next, limit = ODOMETER_PAGE)
            readings = readings + page.items
            cursor = page.nextCursor
            show(current.unit)
            update { it.copy(loadingMore = false) }
        }
    }

    fun delete(id: String) {
        if (current.deleting) return
        update { it.copy(deleting = true, actionError = null) }
        launch({ e -> update { it.copy(deleting = false, actionError = e) } }) {
            try {
                app.api.vehicles.odometerDelete(id)
            } catch (e: ApiException) {
                val owner = odometerOwnerOf(e) ?: throw e
                update { it.copy(deleting = false, actionError = UiError(odometerOwnerMessage(owner), e.code)) }
                return@launch
            }
            update { it.copy(deleting = false, notice = tr("vehicle_history_deleted_toast")) }
            app.changedAt("assets/$assetId", "vehicles", "tasks", "assets")
        }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    fun dismissNotice() {
        update { it.copy(notice = null) }
    }
}
