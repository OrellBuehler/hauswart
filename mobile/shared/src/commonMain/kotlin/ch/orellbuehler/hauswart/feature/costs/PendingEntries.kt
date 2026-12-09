package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.KIND_COST
import ch.orellbuehler.hauswart.offline.KIND_RECEIPT
import ch.orellbuehler.hauswart.offline.OutboxItem
import ch.orellbuehler.hauswart.offline.OutboxState
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.rejectionTextOf
import kotlinx.serialization.SerializationException

/**
 * One entry or receipt that was made without the server and is not sent yet, ready to show above the costs list. The
 * first row of [status] says where it stands: waiting, on its way, or refused by the server and why.
 */
data class PendingRowView(
    /** The outbox id; the cost form takes it to change the entry. */
    val id: String,
    val isReceipt: Boolean,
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
        return PendingRowView(
            id = item.id,
            isReceipt = true,
            title = tr("m_outbox_receipt_title"),
            meta = listOfNotNull(payload?.fileName, payload?.note?.trim()?.takeIf { it.isNotEmpty() }).joinToString(" · "),
            amount = "",
            status = status,
            rejected = rejected,
            sending = sending,
            canEdit = false,
            canRetry = rejected && !sending,
            canDiscard = !sending,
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
    return PendingRowView(
        id = item.id,
        isReceipt = item.kind != KIND_COST,
        title = request?.title ?: tr("m_outbox_entry_title"),
        meta =
            request
                ?.let {
                    listOfNotNull(
                        Dates.short(it.date ?: app.household.today()),
                        costCategoryLabel(it.category),
                        it.payee,
                    ).joinToString(" · ")
                }.orEmpty(),
        amount = request?.let { Money.format(it.amountMinor, it.currency ?: app.household.currency) }.orEmpty(),
        status = status,
        rejected = rejected,
        sending = sending,
        canEdit = request != null && !sending,
        canRetry = rejected && !sending,
        canDiscard = !sending,
    )
}
