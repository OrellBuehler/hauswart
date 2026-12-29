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

class ActivityApi internal constructor(
    private val http: ApiHttp,
) {
    /**
     * Who added, changed or deleted what
     *
     * Newest first. An action that touched several records (a deleted device with its notes, an import) is listed once, by its main entry or the first that fits the filters; `related` counts the others and `?batchId=` lists them all. The log starts on the day the server was updated to the version that has it. Sign-in, passwords and API tokens are not in it, nor is what only the server keeps for itself (synced documents, readings of sensors, notifications sent). The texts of comments are not kept.
     *
     * @param area tasks | appointments | assets | vehicles | rooms | docs | defects | parts | contacts | costs | insurance | household
     *
     * @param entityType household | user | room | floor_plan | asset | asset_note | asset_hint | service_log | odometer_reading | tire_set | fuel_log | task | task_preparation | task_completion | appointment | contact | defect | part | part_movement | doc_page | comment | attachment | document_link | insurance_policy | cost_book | cost_entry | cost_tag | cost_budget | cost_recurrence | settlement | receipt | connection | calendar_target | calendar_feed | guest_link
     *
     * @param source web | app | assistant | api | ha | notification | automation
     *
     * @param action created | updated | archived | restored | undone | deleted
     */
    suspend fun activityList(
        cursor: String? = null,
        limit: Long? = null,
        batchId: String? = null,
        area: String? = null,
        entityType: String? = null,
        entityId: String? = null,
        actorId: String? = null,
        source: String? = null,
        action: String? = null,
        from: String? = null,
        to: String? = null,
        q: String? = null,
    ): ActivityListResponse =
        http.json("GET", "/api/v1/activity", listOf("cursor" to cursor, "limit" to limit, "batchId" to batchId, "area" to area, "entityType" to entityType, "entityId" to entityId, "actorId" to actorId, "source" to source, "action" to action, "from" to from, "to" to to, "q" to q), ActivityListResponse.serializer())

    /**
     * One entry of the activity log with its texts in full
     */
    suspend fun activityGet(
        id: String,
    ): ActivityEntry =
        http.json("GET", "/api/v1/activity/${ApiHttp.segment(id)}", emptyList(), ActivityEntry.serializer())
}

@Serializable
data class ActivityListResponse(
    val items: List<ActivityEntry>,
    val nextCursor: String?,
)
