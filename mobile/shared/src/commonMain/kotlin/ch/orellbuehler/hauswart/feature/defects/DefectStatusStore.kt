package ch.orellbuehler.hauswart.feature.defects

import ch.orellbuehler.hauswart.FEATURE_IDEMPOTENCY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.DefectsAddEventRequest
import ch.orellbuehler.hauswart.api.generated.DefectsStatusRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.outbox.hasPendingLabeled
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** What the status sheet holds: a date (reported on / fixed on) and the note, or for "fixed" the resolution. */
data class DefectStatusForm(
    val date: String = "",
    val text: String = "",
)

data class DefectStatusState(
    val loading: Boolean = true,
    val loadError: UiError? = null,
    val target: String,
    val title: String = "",
    val intro: String = "",
    val submitLabel: String = "",
    val destructive: Boolean = false,
    /** Reported and fixed ask for the date. */
    val needsDate: Boolean = false,
    val dateLabel: String = "",
    /** For "fixed" the text is the resolution, else a note. */
    val textLabel: String = "",
    val minDate: String = "",
    val maxDate: String = "",
    val initial: DefectStatusForm? = null,
    val saving: Boolean = false,
    val error: UiError? = null,
    val fieldErrors: Map<String, String> = emptyMap(),
    /** True once the status changed; the sheet closes. */
    val done: Boolean = false,
    val doneMessage: String = "",
    /** The change is kept on the device and waits for the server (the sheet closes with [doneMessage] saying so). */
    val queued: Boolean = false,
    /** "Offline. Stand: ..." while the defect the sheet starts from is the copy on the device, else null. */
    val offlineText: String? = null,
    /**
     * "Fixed" with a resolution text that changed, and the server cannot be reached: the text is a change of the defect and needs a
     * connection, only the status could be kept. The sheet asks first ([DefectStatusStore.saveWithoutResolution] or cancel).
     */
    val resolutionNeedsConnection: Boolean = false,
)

/** Moves a defect to [target]; the sheet reads the defect first to start with its dates and resolution. */
class DefectStatusStore(
    private val app: HauswartApp,
    private val id: String,
    target: String,
) : Store<DefectStatusState>(DefectStatusState(target = target)) {
    private val target: String = target
    private var resolution = ""
    private var defectTitle = ""

    init {
        load()
    }

    fun retry() {
        load()
    }

    fun save(form: DefectStatusForm) {
        submit(form, withoutResolution = false)
    }

    /** After [DefectStatusState.resolutionNeedsConnection]: keeps the status change alone, the resolution text is not saved. */
    fun saveWithoutResolution(form: DefectStatusForm) {
        submit(form, withoutResolution = true)
    }

    fun dismissResolutionNotice() {
        update { it.copy(resolutionNeedsConnection = false) }
    }

    private fun submit(
        form: DefectStatusForm,
        withoutResolution: Boolean,
    ) {
        if (current.saving) return
        val state = current
        val errors = mutableMapOf<String, String>()
        if (state.needsDate) {
            when {
                !Dates.isValid(form.date) -> errors["date"] = tr("m_field_required")
                form.date > state.maxDate -> errors["date"] = tr("defect_dialog_future")
            }
        }
        if (errors.isNotEmpty()) {
            update { it.copy(fieldErrors = errors, error = null) }
            return
        }
        val text = form.text.trim()
        if (hasPendingLabeled(app, defectTarget(id), DEFECT_STATUS_LABEL)) {
            update { it.copy(error = UiError(tr("m_outbox_waiting"), "outbox_waiting")) }
            return
        }
        val resolutionChanged = target == "fixed" && text != resolution.trim()
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap(), resolutionNeedsConnection = false) }
        launch({ e -> update { it.copy(saving = false, error = if (e.fields.isEmpty()) e else null, fieldErrors = e.fields) } }) {
            // The resolution text is an edit of the defect, which is never kept on the device: say so before the status is kept alone.
            if (resolutionChanged && !withoutResolution && app.household.supports(FEATURE_IDEMPOTENCY) && !serverAnswers()) {
                update { it.copy(saving = false, resolutionNeedsConnection = true) }
                return@launch
            }
            // As on the web: the status first, then the resolution. A resolution that fails leaves the status changed, and says so.
            val delivery =
                statusDelivery(
                    app,
                    id,
                    defectTitle,
                    DefectsStatusRequest(
                        status = target,
                        note = text.ifEmpty { null },
                        reportedOn = if (target == "reported") form.date else null,
                        fixedOn = if (target == "fixed") form.date else null,
                    ),
                )
            val queued = delivery is Delivery.Queued
            var message = if (queued) tr("m_outbox_queued_change") else defectStatusToast(target)
            if (resolutionChanged) {
                if (queued) {
                    message = tr("m_defect_resolution_not_saved")
                } else {
                    try {
                        patchDefectRaw(app, id, JsonObject(mapOf("resolutionMd" to JsonPrimitive(text))))
                        app.changed("defects")
                    } catch (e: ApiException) {
                        message = tr("defect_resolution_failed", "error" to e.message.orEmpty())
                    }
                }
            }
            update { it.copy(saving = false, done = true, queued = queued, doneMessage = message) }
        }
    }

    /** Whether the server gives an answer at all (any answer; a refusal is one): asked once, before something that needs it is kept without it. */
    private suspend fun serverAnswers(): Boolean =
        try {
            app.api.defects.defectsGet(id)
            true
        } catch (e: ApiException) {
            !e.isUnreachable
        }

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            app.household.get()
            val today = app.household.today()
            val reads = app.reads()
            val defect = reads.defectDetail(app, id)
            resolution = defect.resolutionMd
            defectTitle = defect.title
            val reopening = target == "open" && (defect.status == "fixed" || defect.status == "rejected")
            val key = if (reopening) "reopen" else target
            val dialog = if (target == "open" && !reopening) "back" else key
            val needsDate = target == "reported" || target == "fixed"
            update {
                it.copy(
                    loading = false,
                    offlineText = reads.hint(),
                    title = tr("defect_dialog_${dialog}_title"),
                    intro = tr("defect_dialog_${dialog}_description"),
                    submitLabel = defectActionLabel(target, defect.status),
                    destructive = target == "rejected",
                    needsDate = needsDate,
                    dateLabel = tr(if (target == "reported") "defect_dialog_reported_on" else "defect_dialog_fixed_on"),
                    textLabel = tr(if (target == "fixed") "defect_resolution" else "defect_dialog_note"),
                    minDate = defect.discoveredOn,
                    maxDate = today,
                    initial =
                        DefectStatusForm(
                            date =
                                if (!needsDate) {
                                    ""
                                } else if (target == "reported") {
                                    defect.reportedOn ?: today
                                } else {
                                    today
                                },
                            text = if (target == "fixed") defect.resolutionMd else "",
                        ),
                )
            }
        }
    }
}

data class DefectCorrespondenceForm(
    val body: String = "",
    val reference: String = "",
)

data class DefectCorrespondenceState(
    val saving: Boolean = false,
    val error: UiError? = null,
    val fieldErrors: Map<String, String> = emptyMap(),
    val done: Boolean = false,
    /** The entry is kept on the device and waits for the server. */
    val queued: Boolean = false,
)

/** Notes a letter sent or received on a defect. */
class DefectCorrespondenceStore(
    private val app: HauswartApp,
    private val id: String,
) : Store<DefectCorrespondenceState>(DefectCorrespondenceState()) {
    fun save(form: DefectCorrespondenceForm) {
        if (current.saving) return
        if (form.body.isBlank()) {
            update { it.copy(fieldErrors = mapOf("bodyMd" to tr("m_field_required")), error = null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        launch({ e -> update { it.copy(saving = false, error = if (e.fields.isEmpty()) e else null, fieldErrors = e.fields) } }) {
            val delivery =
                eventDelivery(
                    app,
                    id,
                    defectTitleOf(app, id),
                    DefectsAddEventRequest(bodyMd = form.body.trim(), externalRef = form.reference.trim().ifEmpty { null }),
                )
            update { it.copy(saving = false, done = true, queued = delivery is Delivery.Queued) }
        }
    }
}
