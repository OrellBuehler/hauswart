package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.feature.activity.ACTIVITY_SOURCE
import ch.orellbuehler.hauswart.feature.activity.ActivityKeys
import ch.orellbuehler.hauswart.feature.appointments.APPOINTMENTS_SOURCE
import ch.orellbuehler.hauswart.feature.appointments.AppointmentKeys
import ch.orellbuehler.hauswart.feature.attachments.AttachmentKeys
import ch.orellbuehler.hauswart.feature.comments.CommentKeys
import ch.orellbuehler.hauswart.feature.contacts.CONTACTS_SOURCE
import ch.orellbuehler.hauswart.feature.contacts.ContactKeys
import ch.orellbuehler.hauswart.feature.costs.COST_BOOKS_SOURCE
import ch.orellbuehler.hauswart.feature.costs.COST_EXTRAS_SOURCE
import ch.orellbuehler.hauswart.feature.costs.COST_FORECAST_SOURCE
import ch.orellbuehler.hauswart.feature.costs.COST_LEDGER_SOURCE
import ch.orellbuehler.hauswart.feature.costs.CostKeys
import ch.orellbuehler.hauswart.feature.dashboard.DASHBOARD_SOURCE
import ch.orellbuehler.hauswart.feature.dashboard.DashboardKeys
import ch.orellbuehler.hauswart.feature.defects.DEFECTS_SOURCE
import ch.orellbuehler.hauswart.feature.defects.DEFECT_DETAILS_SOURCE
import ch.orellbuehler.hauswart.feature.defects.DefectKeys
import ch.orellbuehler.hauswart.feature.docs.DOCS_SOURCE
import ch.orellbuehler.hauswart.feature.docs.DocKeys
import ch.orellbuehler.hauswart.feature.documents.DOCUMENTS_SOURCE
import ch.orellbuehler.hauswart.feature.documents.DocumentKeys
import ch.orellbuehler.hauswart.feature.emergency.EMERGENCY_SOURCE
import ch.orellbuehler.hauswart.feature.emergency.EmergencyKeys
import ch.orellbuehler.hauswart.feature.floorplan.FLOOR_PLANS_SOURCE
import ch.orellbuehler.hauswart.feature.floorplan.FloorPlanKeys
import ch.orellbuehler.hauswart.feature.inbox.FINANCE_SOURCE
import ch.orellbuehler.hauswart.feature.inbox.FinanceKeys
import ch.orellbuehler.hauswart.feature.insurance.INSURANCE_SOURCE
import ch.orellbuehler.hauswart.feature.insurance.InsuranceKeys
import ch.orellbuehler.hauswart.feature.inventory.ASSETS_SOURCE
import ch.orellbuehler.hauswart.feature.inventory.ASSET_DETAILS_SOURCE
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.ROOMS_SOURCE
import ch.orellbuehler.hauswart.feature.inventory.WARRANTIES_SOURCE
import ch.orellbuehler.hauswart.feature.notifications.NOTIFICATIONS_SOURCE
import ch.orellbuehler.hauswart.feature.notifications.NotificationKeys
import ch.orellbuehler.hauswart.feature.parts.PARTS_SOURCE
import ch.orellbuehler.hauswart.feature.parts.PartKeys
import ch.orellbuehler.hauswart.feature.tasks.TASKS_SOURCE
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.feature.vehicles.VEHICLES_SOURCE
import ch.orellbuehler.hauswart.feature.vehicles.VehicleKeys

/**
 * Every [KeyGroup] of the app: the one list a test enumerates the declared cache keys from (the test also fails for a group in the
 * sources that is missing here). **Add the group of a new area.**
 */
internal val KEY_GROUPS: List<KeyGroup> =
    listOf(
        HouseholdKeys,
        TaskKeys,
        InventoryKeys,
        FloorPlanKeys,
        ContactKeys,
        EmergencyKeys,
        InsuranceKeys,
        DocKeys,
        DocumentKeys,
        FinanceKeys,
        VehicleKeys,
        PartKeys,
        AppointmentKeys,
        DashboardKeys,
        NotificationKeys,
        CostKeys,
        DefectKeys,
        CommentKeys,
        AttachmentKeys,
        ActivityKeys,
    )

/**
 * Every part of the copy on the device, in the order it is kept (a source that reads what another kept comes after it). **The one
 * place to add an area:** write the area's `<Feature>Offline.kt` (a [KeyGroup], fetchers, a [ReplicaSource]), add the group to
 * [KEY_GROUPS] and the source here, and take its keys out of [NOT_YET_REPLICATED] if they were listed. A test fails when a declared
 * key is neither written by a source nor listed below.
 */
internal val REPLICA_SOURCES: List<ReplicaSource> =
    listOf(
        HOUSEHOLD_SOURCE,
        TASKS_SOURCE,
        EMERGENCY_SOURCE,
        ROOMS_SOURCE,
        ASSETS_SOURCE,
        FLOOR_PLANS_SOURCE,
        WARRANTIES_SOURCE,
        ASSET_DETAILS_SOURCE,
        CONTACTS_SOURCE,
        INSURANCE_SOURCE,
        DOCS_SOURCE,
        DOCUMENTS_SOURCE,
        VEHICLES_SOURCE,
        PARTS_SOURCE,
        COST_BOOKS_SOURCE,
        COST_LEDGER_SOURCE,
        COST_EXTRAS_SOURCE,
        COST_FORECAST_SOURCE,
        FINANCE_SOURCE,
        APPOINTMENTS_SOURCE,
        DASHBOARD_SOURCE,
        NOTIFICATIONS_SOURCE,
        DEFECTS_SOURCE,
        DEFECT_DETAILS_SOURCE,
        ACTIVITY_SOURCE,
    )

/**
 * The keys that screens already keep with `OfflineReads` (only after they were open once online) but that no source fills yet,
 * because their area is not converted: key patterns (a trailing `.*` is a prefix) with what is missing. Converting an area
 * moves its keys from here to its source.
 */
internal val NOT_YET_REPLICATED: Map<String, String> = emptyMap()

/** Whether [key] is what [pattern] names: the same key, or, for a pattern ending in `.*`, any key that starts with the part before the star. */
internal fun keyMatches(
    key: String,
    pattern: String,
): Boolean = if (pattern.endsWith(".*")) key.startsWith(pattern.dropLast(1)) else key == pattern
