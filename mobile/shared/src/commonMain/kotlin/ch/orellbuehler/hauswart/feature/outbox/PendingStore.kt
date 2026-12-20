package ch.orellbuehler.hauswart.feature.outbox

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Change
import ch.orellbuehler.hauswart.offline.OutboxItem
import ch.orellbuehler.hauswart.offline.OutboxWarning
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import kotlinx.coroutines.launch

data class PendingState(
    /** The outbox is read from the device. */
    val loading: Boolean = true,
    /** Everything that waits, oldest first: entries, receipts and changes. */
    val rows: List<PendingRowView> = emptyList(),
    /** "2 Einträge sind noch nicht gesendet." while something waits; null otherwise. */
    val note: String? = null,
    /** One line when the outbox could not be read or a file of it was set aside; null otherwise. */
    val warning: String? = null,
    /** Something can be sent right now (nothing is on its way, and an item waits). */
    val canSendNow: Boolean = false,
    /** What a failed action said; the screen shows it once and calls [PendingStore.consumeNotice]. */
    val notice: String? = null,
)

/**
 * Everything the outbox holds, for the screen "Noch nicht gesendet" (More): send now, send a refused item again, discard after the
 * person was asked. Changing an entry is the cost form's (`CostEditStore(..., outboxId)`), which the screen opens for [PendingRowView.canEdit].
 */
class PendingStore(
    private val app: HauswartApp,
) : Store<PendingState>(PendingState()) {
    init {
        scope.launch {
            app.outbox.ensureLoaded()
            // Loading ends with the first rows, so that there is no frame of "nothing waits" in between.
            app.outbox.state.collect { show() }
        }
    }

    /** Pull to refresh and "send now". */
    fun sendNow() {
        app.outbox.sendNow()
    }

    /** Sends a rejected item again, as it is. */
    fun retry(id: String) {
        scope.launch {
            when (app.outbox.retry(id)) {
                Change.Done -> app.outbox.sendNow()
                Change.WriteFailed -> update { it.copy(notice = tr("m_outbox_write_failed")) }
                Change.Gone -> Unit
            }
        }
    }

    /** Throws a waiting or rejected item away for good; the screen asks first. */
    fun discard(id: String) {
        scope.launch {
            if (app.outbox.discard(id) == Change.WriteFailed) update { it.copy(notice = tr("m_outbox_write_failed")) }
        }
    }

    fun consumeNotice() {
        update { it.copy(notice = null) }
    }

    private fun show() {
        val outbox = app.outbox.state.value
        val waiting = outbox.items.count { it.status == STATUS_PENDING }
        update {
            it.copy(
                loading = false,
                rows = outbox.items.map { item -> pendingRowOf(app, item, outbox) },
                note = if (waiting == 0) null else tr("m_outbox_banner", "count" to waiting),
                warning =
                    when (outbox.warning) {
                        OutboxWarning.SetAside -> tr("m_outbox_warning_aside")
                        OutboxWarning.ReadFailed -> tr("m_outbox_warning_read")
                        null -> null
                    },
                canSendNow = waiting > 0 && outbox.sending.isEmpty(),
            )
        }
    }
}

/** The items that wait for [target] (`tasks/<id>`): a screen says so and does not offer the same action again. */
internal fun HauswartApp.pendingFor(target: String): List<OutboxItem> {
    val state = outbox.state.value
    return state.items.filter { (it.target == target || it.madeTarget() == target) && it.id !in state.handed }
}

/** A create (its target is a list's `.../new`) that the server took already: what it made exists, only its files are on their way. */
internal fun OutboxItem.madeSomething(): Boolean = createdId != null && !standalone && target?.endsWith("/new") == true

/**
 * The target of the thing a create made, once the server took it (`defects/new` with its id `x` is also `defects/x`): the photos of a new
 * defect that are still on their way belong to its screen, not only to the list.
 */
private fun OutboxItem.madeTarget(): String? {
    val id = createdId ?: return null
    val list = target?.takeIf { it.endsWith("/new") } ?: return null
    return list.removeSuffix("new") + id
}

/** How many items wait or were refused, for a badge. */
val HauswartApp.pendingCount: Int get() = outbox.state.value.items.size
