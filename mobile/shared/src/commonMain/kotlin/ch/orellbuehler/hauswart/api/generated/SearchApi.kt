// Generated from docs/openapi.json by `bun run mobile:api`. Do not edit.
@file:OptIn(ExperimentalSerializationApi::class)

package ch.orellbuehler.hauswart.api.generated

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.BinaryBody
import ch.orellbuehler.hauswart.api.Patch
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

class SearchApi internal constructor(
    private val http: ApiHttp,
) {
    /**
     * Search pages, assets, rooms, tasks, defects, contacts, parts, care hints, costs and more
     *
     * Full-text search, best match first; every word is matched at the start of a word, then inside a word (`reifen` finds `Winterreifen`), and, for a word that is nowhere, with one typo (from 4 letters on) or two (from 9 on). Cost entries, recurring costs and budgets are left out unless `costs=true` or their `type` asks for them, because older apps do not know these kinds; a caller must skip kinds it does not know. Without `type` the cost entries, budgets and documents each have the `limit` for themselves and follow the other hits, so `items` can hold more than `limit`; cost entries are ordered by date, the newest first. Archived pages, assets, tasks and parts are not searched. Searched fields: titles and names, plus page text, device data and notes, descriptions, a defect's location, a contact's company and notes (never phone, e-mail or address), a part's number, supplier and notes, a hint's text, a cost entry's and a recurring cost's payee and notes; a budget by its category (in the caller's language) and book. Pages are searched without their secret blocks, and every other free text is cut off at the first `:::` block when it mentions a secret, so a snippet never contains secret text. Snippets are plain text. `url` is the app path of the hit.
     *
     * @param type page | asset | room | task | defect | contact | part | asset_hint | insurance_policy | appointment | cost | recurring_cost | budget | document
     */
    suspend fun search(
        q: String,
        type: String? = null,
        costs: Boolean? = null,
        limit: Long? = null,
    ): SearchResponse =
        http.json("GET", "/api/v1/search", listOf("q" to q, "type" to type, "costs" to costs, "limit" to limit), SearchResponse.serializer())
}

@Serializable
data class SearchResponse(
    val items: List<SearchHit>,
)
