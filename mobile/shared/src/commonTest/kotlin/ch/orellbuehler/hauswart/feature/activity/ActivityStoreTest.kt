package ch.orellbuehler.hauswart.feature.activity

import ch.orellbuehler.hauswart.api.generated.ActivityChange
import ch.orellbuehler.hauswart.api.generated.ActivityValue
import ch.orellbuehler.hauswart.feature.applink.LINK_ASSET
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.i18n.ACTIVITY_CHOICES
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val PATH = "/api/v1/activity"
private const val ZONE = "Europe/Zurich"

class ActivityStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun text(value: String?) = if (value == null) "null" else "\"$value\""

    private fun changed(
        field: String,
        before: String? = null,
        after: String? = null,
        type: String = "text",
        cut: Boolean = false,
    ): String {
        fun side(value: String?) = if (value == null) "[]" else """[{"value":"$value","label":null,"currency":null}]"""
        return """{"field":"$field","type":"$type","before":${side(before)},"after":${side(after)},"cut":$cut}"""
    }

    private fun entry(
        id: String,
        action: String = "updated",
        entityType: String = "asset",
        entityId: String = "a1",
        title: String? = "Oven",
        parent: String? = null,
        at: String = "2026-11-21T13:30:00.000Z",
        actor: String? = "Anna",
        source: String = "web",
        tokenName: String? = null,
        url: String? = "/assets/a1",
        related: Int = 0,
        onlyYou: Boolean = false,
        changes: List<String> = emptyList(),
    ): String =
        """{"id":"$id","at":"$at","batchId":"b-$id","action":"$action","entityType":"$entityType","entityId":"$entityId",
            "title":${text(title)},"url":${text(url)},
            "parent":${if (parent == null) "null" else """{"entityType":"asset","entityId":"a1","title":"$parent","url":"/assets/a1"}"""},
            "actor":${if (actor == null) "null" else """{"id":"u1","displayName":"$actor"}"""},"source":"$source",
            "tokenName":${text(tokenName)},"onlyYou":$onlyYou,"related":$related,"changes":[${changes.joinToString(",")}]}"""

    private fun page(
        vararg items: String,
        next: String? = null,
    ) = """{"items":[${items.joinToString(",")}],"nextCursor":${text(next)}}"""

    private fun store(
        entityType: String = "",
        entityId: String = "",
    ): ActivityStore {
        I18n.locale = "de"
        server.household(features = listOf("activity"))
        return ActivityStore(app, entityType, entityId)
    }

    private fun value(
        value: String,
        label: String? = null,
        currency: String? = null,
    ) = ActivityValue(value = value, label = label, currency = currency)

    private fun shown(
        field: String,
        type: String,
        item: ActivityValue,
        entityType: String = "asset",
    ): String {
        I18n.locale = "de"
        return activityValueText(entityType, ActivityChange(field, type, emptyList(), listOf(item), false), item, ZONE)
    }

    @Test
    fun everyTypeOfValueHasItsWords() {
        assertEquals("Küche", shown("roomId", "reference", value("r1", label = "Küche")))
        assertEquals("gelöschter Eintrag", shown("roomId", "reference", value("r1")))
        assertTrue("120.50" in shown("amountMinor", "money", value("12050", currency = "CHF"), "cost_entry"))
        assertEquals("50 %", shown("ownershipBps", "share", value("5000"), "user"))
        assertEquals("Ja", shown("active", "boolean", value("true"), "task"))
        assertEquals("Nein", shown("active", "boolean", value("false"), "task"))
        assertEquals("21.11.2026", shown("date", "date", value("2026-11-21"), "cost_entry"))
        assertTrue("14:30" in shown("completedAt", "instant", value("2026-11-21T13:30:00.000Z"), "task_completion"))
        assertEquals(tr("m_tasks_trigger_unknown"), shown("trigger", "json", value("""{"type":"of_a_newer_server"}"""), "task"))
        assertEquals("geändert", shown("trigger", "json", value("no json"), "task"))
        assertEquals("Backofen", shown("name", "text", value("Backofen")))
    }

    @Test
    fun aChoiceIsReadWithTheWordsOfItsField() {
        assertTrue(ACTIVITY_CHOICES.isNotEmpty())
        assertEquals("Mittel", shown("severity", "choice", value("medium"), "defect"))
        assertEquals("Eintrag", shown("severity", "choice", value("of_a_newer_server"), "defect"))
    }

    @Test
    fun aFieldOfANewerServerHasAGeneralWord() {
        I18n.locale = "de"
        assertEquals("Raum", activityFieldLabel("roomId"))
        assertEquals(tr("activity_field_other"), activityFieldLabel("somethingNew"))
    }

    @Test
    fun aSecretOnlySaysThatItChanged() {
        I18n.locale = "de"
        val view = activityChangeView("connection", ActivityChange("token", "changed", emptyList(), emptyList(), false), ZONE)
        assertTrue(view.hidden)
        assertEquals("geändert", view.after)
        assertEquals("", view.before)
    }

    @Test
    fun entriesAreGroupedByDayInTheHouseholdsTimeZone() =
        runTest {
            server.on(
                "GET",
                PATH,
                page(
                    // half past midnight in Zurich
                    entry("e3", at = "2026-11-21T23:30:00.000Z"),
                    entry("e2", at = "2026-11-21T13:30:00.000Z", source = "assistant", tokenName = "Laptop"),
                    entry("e1", at = "2026-11-20T08:00:00.000Z", actor = null, source = "automation"),
                ),
            )
            val state = store().await { it.days.isNotEmpty() }
            assertEquals(listOf("2026-11-22", "2026-11-21", "2026-11-20"), state.days.map { it.date })
            assertEquals(
                "00:30",
                state.days[0]
                    .rows
                    .single()
                    .time,
            )
            assertEquals("Gerät geändert · Anna", state.days[0].rows[0].meta)
            assertEquals("Gerät geändert · Anna · Assistent «Laptop»", state.days[1].rows[0].meta)
            assertEquals("Gerät geändert · hauswart · Automatisch", state.days[2].rows[0].meta)
            assertFalse(state.filtered)
            assertFalse(state.hasMore)
        }

    @Test
    fun anEntrySaysWhatHappenedAndLeadsToTheRecord() =
        runTest {
            server.on(
                "GET",
                PATH,
                page(
                    entry(
                        "done",
                        "created",
                        "task_completion",
                        "c1",
                        title = "Filter",
                        url = "/tasks/t1",
                        changes = listOf(changed("kind", after = "done", type = "choice")),
                    ),
                    entry("stock", "created", "part_movement", "m1", title = "Filter", url = null),
                    entry("comment", "created", "comment", "k1", title = null, parent = "Oven"),
                    entry("gone", "deleted", url = null, onlyYou = true),
                    entry("new", "of_a_newer_server", "of_a_newer_server"),
                ),
            )
            val rows =
                store()
                    .await { it.days.isNotEmpty() }
                    .days
                    .single()
                    .rows
            assertEquals("Aufgabe erledigt · Anna", rows[0].meta)
            assertEquals(LINK_TASK, rows[0].link?.kind)
            assertEquals("Bestand geändert · Anna", rows[1].meta)
            assertNull(rows[1].link)
            assertEquals("Oven", rows[2].title)
            assertEquals("Kommentar hinzugefügt · Anna", rows[2].meta)
            assertEquals(LINK_ASSET, rows[2].link?.kind)
            assertEquals("Nur für dich sichtbar", rows[3].onlyYou)
            assertFalse(rows[3].crossed)
            assertEquals("Eintrag · Anna", rows[4].meta)
        }

    @Test
    fun anEditShowsItsFirstChangesAndTheOthersOnRequest() =
        runTest {
            val fields = listOf("name", "brand", "model", "category", "color")
            server.on(
                "GET",
                PATH,
                page(
                    entry("many", changes = fields.map { changed(it, "a", "b") }),
                    entry("four", changes = fields.take(4).map { changed(it, "a", "b") }),
                    entry("added", "created", changes = fields.map { changed(it, after = "b") }),
                ),
            )
            val store = store()

            fun rows(state: ActivityState) = state.days.single().rows
            var rows = rows(store.await { it.days.isNotEmpty() })
            assertEquals(3, rows[0].changes.size)
            assertEquals("2 Angaben", rows[0].detailsLabel)
            assertEquals(4, rows[1].changes.size)
            assertNull(rows[1].detailsLabel)
            assertEquals(0, rows[2].changes.size)
            assertEquals("5 Angaben", rows[2].detailsLabel)

            store.toggleDetails("added")
            rows = rows(store.state.value)
            assertEquals(5, rows[2].changes.size)
            assertTrue(rows[2].detailsOpen)
            assertEquals("Name: b", rows[2].changes[0].spoken)
            assertEquals("Name: Vorher: a, Nachher: b", rows[0].changes[0].spoken)
            store.toggleDetails("added")
            assertEquals(0, rows(store.state.value)[2].changes.size)
        }

    @Test
    fun aShortenedTextIsFetchedWhole() =
        runTest {
            server.on("GET", PATH, page(entry("e1", changes = listOf(changed("notesMd", "old", "new …", cut = true)))))
            val store = store()

            fun row(state: ActivityState) =
                state.days
                    .single()
                    .rows
                    .single()
            assertTrue(row(store.await { it.days.isNotEmpty() }).cut)

            server.onError("GET", "$PATH/e1", HttpStatusCode.InternalServerError, "internal")
            store.showWhole("e1")
            assertNotNull(store.await { it.actionError != null }.actionError)
            assertFalse(row(store.state.value).busy)

            server.on("GET", "$PATH/e1", entry("e1", changes = listOf(changed("notesMd", "old", "new and whole"))))
            store.showWhole("e1")
            val whole = row(store.await { !row(it).cut })
            assertEquals("new and whole", whole.changes.single().after)
            assertNull(store.state.value.actionError)
        }

    @Test
    fun theOtherRecordsOfAnActionAreListedOnRequest() =
        runTest {
            server.on("GET", PATH, page(entry("e1", related = 2)))
            server.onQuery("GET", PATH, "batchId=b-e1", page(entry("e1"), entry("e2", title = "Lamp"), next = "c2"))
            server.onQuery("GET", PATH, "cursor=c2", page(entry("e3", title = "Fridge")))
            val store = store()

            fun row(state: ActivityState) =
                state.days
                    .single()
                    .rows
                    .single()
            assertEquals("2 weitere Änderungen", row(store.await { it.days.isNotEmpty() }).relatedLabel)

            store.toggleRelated("e1")
            var row = row(store.await { row(it).relatedOpen })
            assertEquals(listOf("Lamp"), row.related.map { it.title })
            assertEquals("Gerät geändert", row.related.single().meta)
            assertEquals("", row.related.single().time)
            assertTrue(row.relatedMore)

            store.loadRelated("e1")
            row = row(store.await { row(it).related.size == 2 })
            assertEquals(listOf("Lamp", "Fridge"), row.related.map { it.title })
            assertFalse(row.relatedMore)

            store.toggleRelated("e1")
            assertEquals(0, row(store.state.value).related.size)
            store.toggleRelated("e1")
            assertEquals(2, row(store.state.value).related.size)
            assertEquals(2, server.requestsTo("GET", PATH).count { "batchId" in it.query })
        }

    @Test
    fun filtersAndTheSearchAskTheServer() =
        runTest {
            server.on("GET", PATH, page(entry("e1")))
            server.onQuery("GET", PATH, "source=assistant", page(entry("e2", title = "Lamp", source = "assistant")))
            server.onQuery("GET", PATH, "q=fridge", page())
            val store = store()
            val first = store.await { it.days.isNotEmpty() }
            assertEquals(listOf("Alle", "Anna"), first.people.map { it.label })

            store.setSource("assistant")
            store.setPerson("u1")
            store.setFrom("2026-11-01")
            val found =
                store.await { state -> state.filtered && state.days.any { day -> day.rows.any { it.title == "Lamp" } } }
            assertEquals(3, found.filter.count)
            val request = server.awaitRequest("GET", PATH) { "from=2026-11-01" in it.query }
            assertTrue("actorId=u1" in request.query && "source=assistant" in request.query)

            store.resetFilters()
            assertEquals(
                "Oven",
                store
                    .await {
                        !it.filtered &&
                            !it.loading &&
                            it.days
                                .first()
                                .rows
                                .first()
                                .title == "Oven"
                    }.days[0]
                    .rows[0]
                    .title,
            )

            store.search("fridge")
            val none = store.await { it.filtered && it.days.isEmpty() && !it.loading }
            assertNull(none.error)
        }

    @Test
    fun aFilterThatCannotBeAnsweredShowsNoOldEntries() =
        runTest {
            server.on("GET", PATH, page(entry("e1")))
            server.onQuery("GET", PATH, "area=costs", """{"error":{"code":"internal","message":"x"}}""", HttpStatusCode.InternalServerError)
            val store = store()
            store.await { it.days.isNotEmpty() }
            store.setArea("costs")
            val state = store.await { it.error != null }
            assertTrue(state.days.isEmpty())
        }

    @Test
    fun theHistoryOfOneRecordNamesItAndLeadsToTheWholeLog() =
        runTest {
            server.on("GET", PATH, page(entry("e1"), entry("e9", title = "Lamp", entityId = "a9")))
            server.onQuery(
                "GET",
                PATH,
                "entityId=a1",
                page(entry("e2", "created", "comment", "k1", title = null, parent = "Oven"), entry("e1")),
            )
            val store = store("asset", "a1")
            assertTrue(store.state.value.filtered)
            assertEquals("Nur «Oven»", store.await { it.days.isNotEmpty() }.recordText)
            assertTrue("entityType=asset" in server.requestsTo("GET", PATH).first().query)

            store.clearRecord()
            val all = store.await { it.recordText.isEmpty() && !it.filtered && it.days.isNotEmpty() }
            assertEquals(
                listOf("e1", "e9"),
                all.days
                    .single()
                    .rows
                    .map { it.id },
            )
        }

    @Test
    fun aReloadKeepsTheOlderPages() =
        runTest {
            server.on("GET", PATH, page(entry("e2"), next = "c1"))
            server.onQuery("GET", PATH, "cursor=c1", page(entry("e1", at = "2026-11-20T08:00:00.000Z")))
            val store = store()
            assertTrue(store.await { it.days.isNotEmpty() }.hasMore)
            store.loadMore()
            assertFalse(store.await { it.days.size == 2 }.hasMore)

            server.on("GET", PATH, page(entry("e3", title = "Lamp"), entry("e2"), next = "c1"))
            store.refresh()
            val state = store.await { state -> state.days.sumOf { it.rows.size } == 3 }
            assertEquals(listOf("e3", "e2", "e1"), state.days.flatMap { day -> day.rows.map { it.id } })
            assertFalse(state.hasMore)
        }

    @Test
    fun theNewestPageCanBeReadWithoutAConnection() =
        runTest {
            server.on("GET", PATH, page(entry("e1"), next = "c1"))
            val first = store()
            first.await { it.days.isNotEmpty() }

            server.offline = true
            val store = ActivityStore(app)
            val state = store.await { it.days.isNotEmpty() }
            assertNotNull(state.offlineText)
            assertFalse(state.hasMore)

            store.setAction("deleted")
            assertTrue(store.await { it.error != null }.days.isEmpty())
        }
}
