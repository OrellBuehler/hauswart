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

class SyncApi internal constructor(
    private val http: ApiHttp,
) {
    /**
     * Which parts of the data changed: one token per topic
     *
     * For a client that keeps a copy of the household's data: ask first, then read again only the topics whose token differs from the one it saved. `topics` maps each topic (`household`, `tasks`, `appointments`, `assets`, `rooms`, `contacts`, `defects`, `parts`, `costs`, `docs`, `documents`, `insurance`, `vehicles`, `notifications`, `floorPlans`) to an opaque token; only equality means anything. A token moves when a row behind the topic is added, changed or deleted, and, for the topics whose screens show something relative to the date (`tasks`, `assets`, `parts`, `costs`, `vehicles`), when the household's day changes (`today`). A topic covers the lists, details and worked-out numbers of that part of the data (the dashboard is the tasks, costs, defects and parts together) and the names of other rows its screens show (a task shows its device's name, so a renamed device moves the `tasks` token too). `notifications` and `documents` are the caller's own; every other topic is the same for every member. The token is a hash over the number of rows and the newest change time of each table behind the topic, so a change that leaves both as they were (a second edit within the same millisecond, a write that keeps the change time on purpose) is not seen, and a client that must be sure reads the topic again. Cheap enough to ask whenever the app comes to the front.
     */
    suspend fun syncState(): SyncState =
        http.json("GET", "/api/v1/sync/state", emptyList(), SyncState.serializer())
}
