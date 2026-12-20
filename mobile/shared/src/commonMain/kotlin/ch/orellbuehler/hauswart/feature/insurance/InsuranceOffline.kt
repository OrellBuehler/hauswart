package ch.orellbuehler.hauswart.feature.insurance

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.InsurancePolicy
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the insurance screens keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`):
 * `insurance.active` and `insurance.archived` are the two whole lists, as `GET /insurance-policies` answers them (the rows hold
 * everything a policy's own page shows, so the page is taken out of them and needs no request of its own).
 */
internal object InsuranceKeys : KeyGroup() {
    val ACTIVE = key("insurance.active", ListSerializer(InsurancePolicy.serializer()))
    val ARCHIVED = key("insurance.archived", ListSerializer(InsurancePolicy.serializer()))
}

internal suspend fun fetchPolicies(
    app: HauswartApp,
    archived: Boolean,
): List<InsurancePolicy> =
    fetchAll { cursor ->
        val page =
            if (archived) {
                app.api.insurance.insurancePoliciesList(cursor = cursor, limit = 200, archived = true)
            } else {
                app.api.insurance.insurancePoliciesList(cursor = cursor, limit = 200)
            }
        page.items to page.nextCursor
    }

internal suspend fun OfflineReads.activePolicies(app: HauswartApp): List<InsurancePolicy> =
    read(InsuranceKeys.ACTIVE) {
        fetchPolicies(app, false)
    }

internal suspend fun OfflineReads.archivedPolicies(app: HauswartApp): List<InsurancePolicy> =
    read(InsuranceKeys.ARCHIVED) { fetchPolicies(app, true) }

/**
 * One policy: online its own request, without the server the policy is taken out of the two kept lists (the row is the whole policy).
 */
internal suspend fun OfflineReads.policy(
    app: HauswartApp,
    id: String,
): InsurancePolicy =
    readPart(
        InsuranceKeys.ACTIVE,
        fetch = { app.api.insurance.insurancePoliciesGet(id) },
        part = { active -> active.firstOrNull { it.id == id } ?: kept(app, InsuranceKeys.ARCHIVED)?.firstOrNull { it.id == id } },
    )

private suspend fun kept(
    app: HauswartApp,
    key: ch.orellbuehler.hauswart.offline.CacheKey<List<InsurancePolicy>>,
): List<InsurancePolicy>? = app.offline.load(key.name, key.serializer)?.value

/** Both whole lists: two requests (more for over 200 policies). */
internal val INSURANCE_SOURCE =
    ReplicaSource("insurance", setOf("insurance"), keysOf(InsuranceKeys.ACTIVE, InsuranceKeys.ARCHIVED)) {
        keep(InsuranceKeys.ACTIVE, fetchPolicies(app, false))
        keep(InsuranceKeys.ARCHIVED, fetchPolicies(app, true))
    }
