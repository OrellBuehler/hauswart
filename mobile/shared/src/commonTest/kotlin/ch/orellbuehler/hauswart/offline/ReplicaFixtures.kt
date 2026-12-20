package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.feature.garage.appointmentJson
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.contactJson
import ch.orellbuehler.hauswart.feature.inventory.noteJson
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import ch.orellbuehler.hauswart.feature.tasks.ODOMETER
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.feature.tasks.completionJson
import ch.orellbuehler.hauswart.feature.tasks.detailJson
import ch.orellbuehler.hauswart.feature.tasks.page
import ch.orellbuehler.hauswart.feature.tasks.taskJson
import ch.orellbuehler.hauswart.feature.vehicles.vehicleJson
import ch.orellbuehler.hauswart.testing.TestApp

internal const val TODAY = "2026-11-21"

internal val TOPICS =
    listOf("household", "tasks", "appointments", "assets", "rooms", "contacts", "defects", "parts", "costs", "notifications", "vehicles")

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
                "t2" -> taskJson("t2", "Clean oven", status = "overdue", assetId = "a2", assetName = "Oven", openNotes = 1)
                "t3" -> taskJson("t3", "Old chore", status = "ok", archived = true)
                else -> taskJson(id, "Task $id", status = "open")
            }
        val at = updated[id] ?: return base
        return base.replace("\"updatedAt\":\"2026-01-01T00:00:00.000Z\"", "\"updatedAt\":\"$at\"")
    }

    /** Answers everything with the current [ids], [tokens] and [today]. */
    fun publish() {
        server.household(features = SYNC_FEATURES)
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
        server.on("GET", "/api/v1/assets/a1/vehicle", vehicleJson())
        server.on("GET", "/api/v1/assets/a2/notes", page(noteJson("n1", "Crumbs")))
        server.on("GET", "/api/v1/appointments", page(appointmentJson("ap1")))
        server.on("GET", "/api/v1/dashboard", DASHBOARD)
        server.on("GET", "/api/v1/notifications", page(NOTIFICATION))
        server.on("GET", "/api/v1/notifications/unread-count", """{"count":2}""")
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

        val DASHBOARD =
            """{"today":"$TODAY","generatedAt":"${TODAY}T08:00:00.000Z",
            "counts":{"overdue":0,"today":0,"thisWeek":0,"preparations":0},
            "upcoming":{"overdue":[],"today":[],"thisWeek":[],"later":[],"signalBased":[]},
            "preparations":[],"recentCompletions":[],"openDefects":[],"expiringWarranties":[],"orderNow":[],
            "costsYearToDate":{"year":2026,"currency":"CHF","totalMinor":0,"byCategory":[],"byBook":[]},
            "balances":null,"budgetAlerts":null,"pendingFinanceSuggestions":0,"reviewNeededCount":0,"pendingReceiptCount":0}"""
    }
}
