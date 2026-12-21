package ch.orellbuehler.hauswart.feature.inbox

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.FinanceSuggestion
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.OutboxRequest
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonObject

/**
 * What the finance inbox keeps for reading without a connection: whether the person has a finance connection, and the suggestions that
 * wait for a decision. Both belong to the signed-in person (the copy on the device is kept per person, so another person on the same
 * device never sees them). Accepting a suggestion books an entry, a device or a task and stays online-only.
 */
internal object FinanceKeys : KeyGroup() {
    val CONNECTED = key("finance.connected", Boolean.serializer())
    val SUGGESTIONS = key("finance.suggestions", ListSerializer(FinanceSuggestion.serializer()))
}

internal suspend fun fetchConnected(app: HauswartApp): Boolean =
    hasFinanceConnection(
        app.api.integrations
            .integrationsList()
            .items,
    )

internal suspend fun fetchSuggestions(app: HauswartApp): List<FinanceSuggestion> =
    fetchAll { cursor ->
        val page = app.api.finance.financeSuggestionsList(status = "pending", limit = 200, cursor = cursor)
        page.items to page.nextCursor
    }

/** Two requests (the connections, then the pending suggestions, one per 200). */
internal val FINANCE_SOURCE =
    ReplicaSource("finance-inbox", setOf("costs"), keysOf(FinanceKeys.CONNECTED, FinanceKeys.SUGGESTIONS)) {
        keep(FinanceKeys.CONNECTED, fetchConnected(app))
        keep(FinanceKeys.SUGGESTIONS, fetchSuggestions(app))
    }

/*
 * Dismissing a suggestion is the one action of the inbox that waits for a connection: `POST /finance/suggestions/{id}/dismiss` has no
 * body and a repeat of it changes nothing. If the suggestion was accepted meanwhile (on the web, by another device) the server
 * refuses with 409 `suggestion_decided`, and the waiting row says that it was refused. Accepting stays online-only: it books
 * something, and the person has to see what.
 */

internal const val DISMISS_TARGET = "finance/dismiss/"

internal fun dismissTarget(id: String) = DISMISS_TARGET + id

/** What the copy of the inbox fetches again (`finance/<what>` names the source, not a book of the ledger). */
internal const val FINANCE_INBOX = "finance/inbox"

internal suspend fun dismissDelivery(
    app: HauswartApp,
    id: String,
    title: String,
): Delivery<FinanceSuggestion> {
    val request =
        OutboxRequest(
            path = "/api/v1/finance/suggestions/${ApiHttp.segment(id)}/dismiss",
            body = JsonObject(emptyMap()),
            topics = listOf("costs"),
            label = OutboxLabel("m_outbox_label_suggestion_dismiss", mapOf("title" to title)),
            target = dismissTarget(id),
        )
    return sendOrQueue(app, request, FinanceSuggestion.serializer()) { app.api.finance.financeSuggestionsDismiss(id) }
}
