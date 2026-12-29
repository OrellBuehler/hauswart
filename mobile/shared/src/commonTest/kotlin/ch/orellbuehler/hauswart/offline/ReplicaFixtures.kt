package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.feature.costs.balances
import ch.orellbuehler.hauswart.feature.costs.costBook
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.costs.settlement
import ch.orellbuehler.hauswart.feature.costs.summary
import ch.orellbuehler.hauswart.feature.defects.attachmentJson
import ch.orellbuehler.hauswart.feature.defects.commentJson
import ch.orellbuehler.hauswart.feature.defects.defectDetailJson
import ch.orellbuehler.hauswart.feature.defects.defectJson
import ch.orellbuehler.hauswart.feature.docs.docPageJson
import ch.orellbuehler.hauswart.feature.docs.docSummaryJson
import ch.orellbuehler.hauswart.feature.forecast.forecastJson
import ch.orellbuehler.hauswart.feature.garage.appointmentJson
import ch.orellbuehler.hauswart.feature.garage.policyJson
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.contactJson
import ch.orellbuehler.hauswart.feature.inventory.hintJson
import ch.orellbuehler.hauswart.feature.inventory.noteJson
import ch.orellbuehler.hauswart.feature.inventory.partJson
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import ch.orellbuehler.hauswart.feature.inventory.serviceJson
import ch.orellbuehler.hauswart.feature.tasks.ODOMETER
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.feature.tasks.completionJson
import ch.orellbuehler.hauswart.feature.tasks.detailJson
import ch.orellbuehler.hauswart.feature.tasks.page
import ch.orellbuehler.hauswart.feature.tasks.taskJson
import ch.orellbuehler.hauswart.feature.vehicles.fuelLogJson
import ch.orellbuehler.hauswart.feature.vehicles.readingJson
import ch.orellbuehler.hauswart.feature.vehicles.statsJson
import ch.orellbuehler.hauswart.feature.vehicles.tireSetJson
import ch.orellbuehler.hauswart.feature.vehicles.vehicleJson
import ch.orellbuehler.hauswart.testing.TestApp

internal const val TODAY = "2026-11-21"

internal val TOPICS =
    listOf(
        "household",
        "tasks",
        "appointments",
        "assets",
        "rooms",
        "contacts",
        "defects",
        "parts",
        "costs",
        "notifications",
        "vehicles",
        "insurance",
        "docs",
        "documents",
        "floorPlans",
    )

/**
 * A household of a few tasks for the tests of the copy on the device: every endpoint a source of the first areas fetches, and the
 * sync state with one token per topic that a test moves with [move]. [t1] counts an odometer of the vehicle `a1`, [t2] belongs to
 * the device `a2` that has an open note, [t3] is archived.
 */
internal class ReplicaWorld(
    val server: TestApp,
) {
    val tokens: MutableMap<String, String> = TOPICS.associateWith { "${it}0" }.toMutableMap()
    var today: String = TODAY
    val ids: MutableList<String> = mutableListOf("t1", "t2", "t3")
    val updated: MutableMap<String, String> = mutableMapOf()
    val openNotes: MutableMap<String, Int> = mutableMapOf()

    /** The tasks whose detail carries a preparation (its state follows the date). */
    val withPreparations: MutableSet<String> = mutableSetOf()

    /** How many completions a task's detail carries as `recentCompletions` (the newest ones; 20 is a full page). */
    val recentCompletions: MutableMap<String, Int> = mutableMapOf()

    fun detail(id: String): String {
        val preparations =
            if (id in withPreparations) {
                """[{"id":"p1","taskId":"$id","title":"Buy filter","kind":"generic","leadDays":null,"leadValue":null,"partId":null,"qty":1,"sortOrder":0,"state":"not_yet"}]"""
            } else {
                "[]"
            }
        val recent = (1..(recentCompletions[id] ?: 0)).joinToString(",") { completionJson("r$it", id) }
        return detailJson(task(id), preparations).replace("\"recentCompletions\":[]", "\"recentCompletions\":[$recent]")
    }

    fun task(id: String): String {
        val base =
            when (id) {
                "t1" -> taskJson("t1", "Service car", status = "due", trigger = ODOMETER, assetId = "a1", assetName = "Car")
                "t2" ->
                    taskJson(
                        "t2",
                        "Clean oven",
                        status = "overdue",
                        assetId = "a2",
                        assetName = "Oven",
                        openNotes =
                            openNotes["t2"] ?: 1,
                    )
                "t3" -> taskJson("t3", "Old chore", status = "ok", archived = true)
                else -> taskJson(id, "Task $id", status = "open")
            }
        val at = updated[id] ?: return base
        return base.replace("\"updatedAt\":\"2026-01-01T00:00:00.000Z\"", "\"updatedAt\":\"$at\"")
    }

    /** More stubs for a bigger household: set again after every [publish], so that moving a token does not shrink the world back. */
    var extend: (TestApp) -> Unit = {}

    /** Answers everything with the current [ids], [tokens] and [today]. */
    fun publish() {
        server.household(features = SYNC_FEATURES + "costForecast")
        server.on(
            "GET",
            "/api/v1/sync/state",
            """{"today":"$today","topics":{${tokens.entries.joinToString(",") { "\"${it.key}\":\"${it.value}\"" }}}}""",
        )
        server.on("GET", "/api/v1/tasks", page(*ids.map { task(it) }.toTypedArray()))
        ids.forEach { id ->
            server.on("GET", "/api/v1/tasks/$id", detail(id))
            server.on("GET", "/api/v1/tasks/$id/parts", page())
        }
        server.on("GET", "/api/v1/completions", page(completionJson("c1")))
        server.on("GET", "/api/v1/rooms", page(roomJson("r1", "Kitchen")))
        server.on("GET", "/api/v1/assets", page(assetJson("a1", "Car", kind = "vehicle"), assetJson("a2", "Oven")))
        server.on("GET", "/api/v1/contacts", page(contactJson("k1", "Plumber")))
        server.on("GET", "/api/v1/contacts/k1", contactJson("k1", "Plumber").dropLast(1) + ""","assets":[]}""")
        server.on("GET", "/api/v1/insurance-policies", page(policyJson("ins1", title = "Household")))
        server.on("GET", "/api/v1/insurance-policies/ins1", policyJson("ins1", title = "Household"))
        server.on("GET", "/api/v1/emergency", EMERGENCY)
        server.on("GET", "/api/v1/pages", page(docSummaryJson("boiler", "Boiler")))
        server.on("GET", "/api/v1/pages/boiler", docPageJson("boiler", "Boiler"))
        server.on("GET", "/api/v1/assets/a1/vehicle", vehicleJson())
        server.on("GET", "/api/v1/assets/a2/notes", page(noteJson("n1", "Crumbs")))
        server.on("GET", "/api/v1/assets/a1/notes", page())
        server.on("GET", "/api/v1/warranties", page())
        server.on("GET", "/api/v1/hints", page(hintJson("h1", "Water weekly", assetId = "a2")))
        listOf("a1", "a2").forEach { id ->
            server.on("GET", "/api/v1/assets/$id/service-log", page(serviceJson("sl-$id", "Descaled")))
            server.on("GET", "/api/v1/assets/$id/contacts", page())
            server.on("GET", "/api/v1/assets/$id/parts", page())
        }
        server.on("GET", "/api/v1/assets/a1/odometer", page(readingJson("o1", 45200.0, "2026-11-01")))
        server.on("GET", "/api/v1/assets/a1/fuel-logs", page(fuelLogJson("f1")))
        server.on("GET", "/api/v1/assets/a1/tire-sets", page(tireSetJson("s1", mounted = true)))
        server.on("GET", "/api/v1/tire-sets/s1", tireSetJson("s1", mounted = true).dropLast(1) + ""","events":[]}""")
        server.on("GET", "/api/v1/assets/a1/vehicle/stats", statsJson())
        server.on("GET", "/api/v1/assets/a1/insurance-policies", page())
        server.on(
            "GET",
            "/api/v1/cost-books",
            page(costBook("b1", "Haushalt", isDefault = true, entryCount = 2), costBook("b2", "Wohnung", entryCount = 1)),
        )
        server.on("GET", "/api/v1/costs", page(costEntry("e1", bookId = "b1"), costEntry("e2", bookId = "b1", date = "2026-10-01")))
        server.on("GET", "/api/v1/costs/summary", summary())
        server.on("GET", "/api/v1/costs/balances", balances())
        server.on("GET", "/api/v1/settlements", page(settlement("s1")))
        server.on("GET", "/api/v1/cost-tags", """{"items":[]}""")
        server.on("GET", "/api/v1/costs/exchange-rates", """{"baseCurrency":"CHF","items":[]}""")
        server.on("GET", "/api/v1/costs/recent-categories", """{"entriesPerBook":100,"items":[]}""")
        server.on("GET", "/api/v1/cost-budgets", """{"items":[]}""")
        server.on("GET", "/api/v1/costs/budgets/status", """{"year":2026,"month":11,"currency":"CHF","warningPercent":80,"items":[]}""")
        server.on("GET", "/api/v1/cost-recurrences", """{"items":[]}""")
        server.on("GET", "/api/v1/costs/forecast", forecastJson())
        server.on("GET", "/api/v1/integrations", page())
        server.on("GET", "/api/v1/finance/suggestions", page())
        server.on("GET", "/api/v1/parts", page(partJson("p1", "Filter")))
        server.on("GET", "/api/v1/parts/order-now", """{"items":[]}""")
        server.on("GET", "/api/v1/parts/p1", partJson("p1", "Filter").dropLast(1) + ""","assets":[],"tasks":[],"recentMovements":[]}""")
        server.on("GET", "/api/v1/appointments", page(appointmentJson("ap1")))
        server.on("GET", "/api/v1/dashboard", DASHBOARD)
        server.on("GET", "/api/v1/notifications", page(NOTIFICATION))
        server.on("GET", "/api/v1/notifications/unread-count", """{"count":2}""")
        server.on(
            "GET",
            "/api/v1/defects",
            page(defectJson("d1", 1, comments = 1), defectJson("d2", 2, title = "Old stain", status = "fixed")),
        )
        server.on("GET", "/api/v1/defects/d1", defectDetailJson("d1", 1, comments = 1))
        server.on("GET", "/api/v1/defects/d2", defectDetailJson("d2", 2, title = "Old stain", status = "fixed"))
        server.on("GET", "/api/v1/comments", page(commentJson("cm1", "Called the landlord")))
        server.on("GET", "/api/v1/attachments", page(attachmentJson("at1")))
        extend(server)
    }

    /** The server's tokens of [topics] changed. */
    fun move(vararg topics: String) {
        topics.forEach { tokens[it] = tokens.getValue(it) + "x" }
        publish()
    }

    /** The requests so far, as `METHOD path`. */
    fun requests(): List<String> = server.requests.map { "${it.method} ${it.path}" }

    /** The requests made since [from] requests (`before.size`), without the household's. */
    fun since(from: Int): List<String> =
        server.requests
            .drop(from)
            .map { "${it.method} ${it.path}" }
            .filter { it != "GET /api/v1/household" && it != "GET /api/v1/users/directory" }

    companion object {
        val NOTIFICATION =
            """{"id":"n1","kind":"due","taskId":"t2","titleKey":"notification_due","params":{"title":"Clean oven","date":"2026-11-20"},
            "url":"/tasks/t2","createdAt":"2026-11-20T10:00:00.000Z","readAt":null}"""

        val EMERGENCY =
            """{"household":{"name":"Example Home"},"pages":[],"contacts":[],"assets":[],"insurance":[]}"""

        val DASHBOARD =
            """{"today":"$TODAY","generatedAt":"${TODAY}T08:00:00.000Z",
            "counts":{"overdue":0,"today":0,"thisWeek":0,"preparations":0},
            "upcoming":{"overdue":[],"today":[],"thisWeek":[],"later":[],"signalBased":[]},
            "preparations":[],"recentCompletions":[],"openDefects":[],"expiringWarranties":[],"orderNow":[],
            "costsYearToDate":{"year":2026,"currency":"CHF","totalMinor":0,"byCategory":[],"byBook":[]},
            "balances":null,"budgetAlerts":null,"pendingFinanceSuggestions":0,"reviewNeededCount":0,"pendingReceiptCount":0}"""
    }
}
