package ch.orellbuehler.hauswart.feature.outbox

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.feature.costs.costCategoryLabel
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.KIND_COST
import ch.orellbuehler.hauswart.offline.KIND_RECEIPT
import ch.orellbuehler.hauswart.offline.KIND_REQUEST
import ch.orellbuehler.hauswart.offline.OutboxItem
import ch.orellbuehler.hauswart.offline.OutboxState
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.canSendAgain
import ch.orellbuehler.hauswart.offline.partial
import ch.orellbuehler.hauswart.offline.rejectionTextOf
import kotlinx.serialization.SerializationException

/**
 * One entry, receipt or change that was made without the server and is not sent yet, ready to show in a list. [status] says
 * where it stands: waiting, on its way, or refused by the server and why.
 */
data class PendingRowView(
    /** The outbox id; the cost form takes it to change the entry. */
    val id: String,
    val isReceipt: Boolean,
    /** A cost entry or a receipt: the costs list shows these; the rest only the screen of everything that waits. */
    val isCost: Boolean,
    val title: String,
    /** Date, category and payee of an entry; file and note of a receipt. */
    val meta: String,
    /** The amount of an entry; empty for a receipt. */
    val amount: String,
    val status: String,
    /** The server refused it: the person changes it, sends it again or throws it away. */
    val rejected: Boolean,
    val sending: Boolean,
    /** An entry can be changed (a receipt cannot: take the photo again). */
    val canEdit: Boolean,
    val canRetry: Boolean,
    val canDiscard: Boolean,
    /** What the confirmation before a discard says: the item is lost, or, when its entry exists already, only the photos. */
    val discardText: String = "",
)

internal fun pendingRowOf(
    app: HauswartApp,
    item: OutboxItem,
    state: OutboxState,
): PendingRowView {
    val sending = item.id in state.sending
    val rejected = item.status == STATUS_REJECTED
    val status =
        when {
            sending -> tr("m_outbox_sending")
            rejected -> tr("m_outbox_rejected", "message" to rejectionTextOf(item))
            state.unreachable -> tr("m_outbox_pending_unreachable")
            else -> tr("m_outbox_pending")
        }
    if (item.kind == KIND_RECEIPT) {
        val payload = item.receipt
        val fuel = payload?.fuel
        val what =
            if (fuel == null) {
                listOf(payload?.fileName)
            } else {
                val reading = fuel.odometer.toDoubleOrNull()?.let { odometerText(it, fuel.unit) }
                listOf(fuel.vehicleName, reading, Dates.short(fuel.date))
            }
        return PendingRowView(
            id = item.id,
            isReceipt = true,
            isCost = true,
            title =
                tr(
                    when {
                        fuel == null -> "m_outbox_receipt_title"
                        fuel.electric -> "fuel_receipt_kind_charge"
                        else -> "fuel_receipt_kind"
                    },
                ),
            meta = (what + payload?.note?.trim()?.takeIf { it.isNotEmpty() }).filterNot { it.isNullOrEmpty() }.joinToString(" · "),
            amount = "",
            status = status,
            rejected = rejected,
            sending = sending,
            canEdit = false,
            canRetry = rejected && !sending,
            canDiscard = !sending,
            discardText = tr("m_outbox_discard_text"),
        )
    }
    if (item.kind == KIND_REQUEST) {
        return PendingRowView(
            id = item.id,
            isReceipt = false,
            isCost = false,
            title = item.label?.text() ?: tr("m_outbox_request_title"),
            meta = "",
            amount = "",
            status = status,
            rejected = rejected,
            sending = sending,
            canEdit = false,
            canRetry = canSendAgain(item) && !sending,
            canDiscard = !sending,
            discardText =
                if (item.partial) tr("m_outbox_discard_photos_text") else tr("m_outbox_discard_text"),
        )
    }
    val request =
        item.request?.let {
            try {
                ApiHttp.JSON.decodeFromJsonElement(CostsCreateRequest.serializer(), it)
            } catch (e: SerializationException) {
                null
            } catch (e: IllegalArgumentException) {
                null
            }
        }
    if (item.kind == KIND_COST && item.partial) {
        // The entry is in the list already: this row is about its receipt only.
        return PendingRowView(
            id = item.id,
            isReceipt = true,
            isCost = true,
            title = tr("m_outbox_cost_receipt_title", "title" to request?.title.orEmpty()),
            meta = item.files.joinToString(" · ") { it.fileName },
            amount = "",
            status = status,
            rejected = rejected,
            sending = sending,
            canEdit = false,
            canRetry = rejected && !sending,
            canDiscard = !sending,
            discardText = tr("m_outbox_discard_receipt_text"),
        )
    }
    return PendingRowView(
        id = item.id,
        isReceipt = item.kind != KIND_COST,
        isCost = true,
        title = request?.title ?: tr("m_outbox_entry_title"),
        meta =
            request
                ?.let {
                    listOfNotNull(
                        Dates.short(it.date ?: app.household.today()),
                        costCategoryLabel(it.category),
                        it.payee,
                        if (item.files.isEmpty()) null else tr("m_outbox_with_receipt"),
                    ).joinToString(" · ")
                }.orEmpty(),
        amount = request?.let { Money.format(it.amountMinor, it.currency ?: app.household.currency) }.orEmpty(),
        status = status,
        rejected = rejected,
        sending = sending,
        canEdit = request != null && !sending,
        canRetry = rejected && !sending,
        canDiscard = !sending,
        discardText = tr("m_outbox_discard_text"),
    )
}
