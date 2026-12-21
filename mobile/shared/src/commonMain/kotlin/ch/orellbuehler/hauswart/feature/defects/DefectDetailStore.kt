package ch.orellbuehler.hauswart.feature.defects

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.outbox.hintsFor
import ch.orellbuehler.hauswart.feature.outbox.pendingFor
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import kotlinx.coroutines.launch

data class DefectDetailState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val view: DefectView? = null,
    val deleting: Boolean = false,
    /** A failed delete; the defect is still shown. */
    val actionError: UiError? = null,
    /** True once the defect is gone: the screen closes. */
    val deleted: Boolean = false,
    /** "Offline. Stand: ..." while the defect is the copy on the device, else null. */
    val offlineText: String? = null,
    /** "Wartet auf den Versand" while a change of this defect waits in the outbox. */
    val waitingText: String? = null,
    /** "Konnte nicht gesendet werden: ..." while the server refused a change of it. */
    val refusedText: String? = null,
    /** A status change waits: another one is not offered until it is sent or discarded (it would be checked against the old status). */
    val statusWaiting: Boolean = false,
)

class DefectDetailStore(
    private val app: HauswartApp,
    private val id: String,
) : Store<DefectDetailState>(DefectDetailState()) {
    init {
        onChange(app, "defects") { if (!current.deleted) load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect { showHints() }
        }
    }

    private fun showHints() {
        val (waiting, refused) = hintsFor(app, defectTarget(id))
        val statusWaiting = app.pendingFor(defectTarget(id)).any { it.status == STATUS_PENDING && it.label?.key == DEFECT_STATUS_LABEL }
        update { it.copy(waitingText = waiting, refusedText = refused, statusWaiting = statusWaiting) }
    }

    fun refresh() {
        load()
    }

    fun delete() {
        if (current.deleting) return
        update { it.copy(deleting = true, actionError = null) }
        launch({ e -> update { it.copy(deleting = false, actionError = e) } }) {
            app.api.defects.defectsDelete(id)
            update { it.copy(deleting = false, deleted = true) }
            app.changed("defects", "tasks")
        }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    private fun load() {
        update { it.copy(loading = it.view == null, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            app.household.get()
            val reads = app.reads()
            val defect = reads.defectDetail(app, id)
            update {
                it.copy(
                    loading = false,
                    view = defectView(defect, app.household.today(), app.household.timezone),
                    offlineText = reads.hint(),
                )
            }
            showHints()
        }
    }
}

/** The text of the toast after a status change. */
fun defectStatusToast(status: String): String = tr("defect_status_toast", "status" to defectStatusLabel(status))
