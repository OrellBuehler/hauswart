package ch.orellbuehler.hauswart.feature.costbooks

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.CostOption
import ch.orellbuehler.hauswart.feature.costs.GROUP_PEOPLE
import ch.orellbuehler.hauswart.feature.costs.HOUSEHOLD_PEOPLE
import ch.orellbuehler.hauswart.feature.costs.costBook
import ch.orellbuehler.hauswart.feature.costs.costsHousehold
import ch.orellbuehler.hauswart.feature.costs.costsPeopleHousehold
import ch.orellbuehler.hauswart.feature.costs.page
import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BookPeopleTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val members = listOf(CostOption("u1", "Anna"), CostOption("u2", "Ben"))

    @AfterTest
    fun tearDown() = server.close()

    private fun decode(json: String): CostBook = ApiHttp.JSON.decodeFromString(CostBook.serializer(), json)

    private val trip = decode(costBook("g1", "Reise", split = "equal", group = true, participants = GROUP_PEOPLE))
    private val household = decode(costBook("b1", "Haushalt", group = false, participants = HOUSEHOLD_PEOPLE))

    // --- the form ---

    @Test
    fun anOrdinaryBookHasNoPeopleOfItsOwnAndAGroupBookHasEverybodyItLists() {
        assertEquals(emptyList(), peopleFormOf(household))
        val people = peopleFormOf(trip)
        assertEquals(listOf("m:u1", "m:u2", "o:p1", "o:p2"), people.map { it.key })
        assertEquals(listOf("u1", "u2", "", ""), people.map { it.userId })
        assertEquals(listOf("", "", "p1", "p2"), people.map { it.participantId })
        assertEquals(listOf("", "", "Carla", "Dario"), people.map { it.name })
        assertEquals(listOf(false, false, false, true), people.map { it.archived })
        val form = bookFormOf(trip)
        assertTrue(form.ownPeople)
        assertFalse(bookFormOf(household).ownPeople)
    }

    @Test
    fun ownPeopleStartWithEveryMemberAndNeverSplitByOwnership() {
        val form = ownPeopleOf(BookForm(name = "Reise", defaultSplitMode = "ownership"), members)
        assertTrue(form.ownPeople)
        assertEquals(listOf("u1", "u2"), form.people.map { it.userId })
        assertEquals("equal", form.defaultSplitMode)
        assertEquals("none", ownPeopleOf(BookForm(defaultSplitMode = "none"), members).defaultSplitMode)
    }

    @Test
    fun ownPeopleKeepWhatWasTypedWhenTheModeIsSwitchedBackAndForth() {
        val typed = addOutsideTo(ownPeopleOf(BookForm(), members), "Carla")
        val household = typed.copy(ownPeople = false)
        assertEquals(typed.people, ownPeopleOf(household, members).people)
    }

    @Test
    fun membersAreTickedAndUntickedAndOutsidePeopleAddedByName() {
        var form = ownPeopleOf(BookForm(), members)
        form = toggleMemberIn(form, "u2")
        assertEquals(listOf("u1"), form.people.map { it.userId })
        form = toggleMemberIn(form, "u2")
        assertEquals(listOf("u1", "u2"), form.people.map { it.userId })
        form = addOutsideTo(form, "  Carla ")
        assertEquals("Carla", form.people.last().name)
        assertEquals("", form.people.last().userId)
        assertEquals("n1", form.people.last().key)
        form = addOutsideTo(form, "Dario")
        assertEquals("n2", form.people.last().key)
    }

    @Test
    fun aNameThatIsEmptyTooLongOrTakenAddsNobody() {
        val form = addOutsideTo(ownPeopleOf(BookForm(), members), "Carla")
        assertEquals(tr("m_field_required"), nameProblemOf(form, "  "))
        assertEquals(tr("costbook_people_name_too_long", "max" to 60), nameProblemOf(form, "x".repeat(61)))
        assertNull(nameProblemOf(form, "x".repeat(60)))
        assertEquals(tr("costbook_people_name_duplicate"), nameProblemOf(form, " CARLA "))
        assertNull(nameProblemOf(form, "Carla", except = "n1"))
        assertEquals(form, addOutsideTo(form, "carla"))
        assertEquals(form, addOutsideTo(form, ""))
    }

    @Test
    fun anOutsidePersonIsRenamedArchivedAndRemoved() {
        var form = addOutsideTo(ownPeopleOf(BookForm(), members), "Carla")
        form = renameOutsideIn(form, "n1", "Carlotta")
        assertEquals("Carlotta", form.people.last().name)
        form = renameOutsideIn(form, "m:u1", "Hacker")
        assertEquals(listOf("", ""), form.people.filter { it.userId.isNotEmpty() }.map { it.name })
        form = archivePersonIn(form, "n1", true)
        assertTrue(form.people.last().archived)
        form = archivePersonIn(form, "m:u2", true)
        assertTrue(form.people.first { it.userId == "u2" }.archived)
        form = removePersonFrom(form, "n1")
        assertEquals(listOf("u1", "u2"), form.people.map { it.userId })
    }

    @Test
    fun aGroupBookNeedsTwoToTwentyPeopleWithNamesThatDoNotClash() {
        assertTrue(checkBookPeople(BookForm()).ok)
        val none = ownPeopleOf(BookForm(), emptyList())
        assertEquals(tr("costbook_people_min"), checkBookPeople(none).people)
        val one = toggleMemberIn(none, "u1")
        assertEquals(tr("costbook_people_min"), checkBookPeople(one).first)
        val two = toggleMemberIn(one, "u2")
        assertTrue(checkBookPeople(two).ok)

        var many = none
        repeat(COST_BOOK_PARTICIPANTS_MAX) { many = addOutsideTo(many, "Person $it") }
        assertTrue(checkBookPeople(many).ok)
        val tooMany = many.copy(people = many.people + memberPerson("u1"))
        assertEquals(tr("costbook_people_max", "max" to 20), checkBookPeople(tooMany).people)

        val clash =
            two.copy(
                people =
                    two.people + BookPersonForm("n1", "", "", "Carla", false) + BookPersonForm("n2", "", "", "carla", false),
            )
        val check = checkBookPeople(clash)
        assertFalse(check.ok)
        assertEquals(setOf("n1", "n2"), check.names.keys)
        val blank = two.copy(people = two.people + BookPersonForm("n1", "", "", "  ", false))
        assertEquals(tr("m_field_required"), checkBookPeople(blank).names["n1"])
    }

    // --- what is sent ---

    @Test
    fun peopleAreSentAsMembersKnownOutsidePeopleAndNewNames() {
        var form = bookFormOf(trip)
        form = addOutsideTo(form, " Emil ")
        val sent = participantsRequest(form)
        assertEquals(
            listOf(
                PersonRequest(userId = "u1"),
                PersonRequest(userId = "u2"),
                PersonRequest(participantId = "p1", name = "Carla"),
                PersonRequest(participantId = "p2", name = "Dario", archived = true),
                PersonRequest(name = "Emil"),
            ),
            sent,
        )
    }

    @Test
    fun aNewBookSendsItsPeopleOnlyWhenTheyAreItsOwn() {
        assertNull(createParticipants(BookForm(name = "Haushalt")))
        val form = addOutsideTo(ownPeopleOf(BookForm(name = "Reise"), members), "Carla")
        val sent = assertNotNull(createParticipants(form))
        assertEquals(listOf("u1", "u2", null), sent.map { it.userId })
        assertEquals(listOf(null, null, "Carla"), sent.map { it.name })
    }

    @Test
    fun nothingIsSentWhenThePeopleAreAsTheyWere() {
        assertNull(participantsChange(bookFormOf(trip), trip))
        assertNull(participantsChange(bookFormOf(household), household))
    }

    @Test
    fun aChangeOfPeopleIsTheWholeListAndMakingTheBookOrdinaryAgainIsAnEmptyOne() {
        val renamed = renameOutsideIn(bookFormOf(trip), "o:p1", "Carlotta")
        assertEquals(
            PersonRequest(participantId = "p1", name = "Carlotta"),
            participantsChange(renamed, trip)?.first { it.participantId == "p1" },
        )
        assertEquals(emptyList(), participantsChange(bookFormOf(trip).copy(ownPeople = false), trip))
        val grouped = ownPeopleOf(bookFormOf(household), members)
        assertEquals(listOf("u1", "u2"), participantsChange(grouped, household)?.map { it.userId })
    }

    // --- a refused save ---

    private fun conflict(vararg rows: String): UiError =
        UiError(
            "conflict",
            "conflict",
            details = Json.parseToJsonElement("""{"people":[${rows.joinToString(",")}]}"""),
        )

    private val carlaRow = """{"userId":null,"participantId":"p1","name":"Carla","entryCount":3,"settlementCount":1}"""
    private val benRow = """{"userId":"u2","participantId":null,"name":"Ben","entryCount":1,"settlementCount":0}"""

    @Test
    fun theConflictsOfAnAnswerAreReadAndOtherErrorsHaveNone() {
        val people = peopleConflictsOf(conflict(carlaRow, benRow))
        assertEquals(listOf("p1", ""), people.map { it.participantId })
        assertEquals(listOf("", "u2"), people.map { it.userId })
        assertEquals(listOf(3L, 1L), people.map { it.entryCount })
        assertEquals(emptyList(), peopleConflictsOf(UiError("x", "invalid_request")))
        assertEquals(emptyList(), peopleConflictsOf(UiError("x", "conflict")))
        assertEquals(
            emptyList(),
            peopleConflictsOf(UiError("x", "conflict", details = Json.parseToJsonElement("""{"people":[{"name":"Nobody"},5]}"""))),
        )
    }

    @Test
    fun aConflictLineNamesThePersonAndWhatTheyArePartOf() {
        val carla = peopleConflictsOf(conflict(carlaRow)).single()
        assertEquals(
            tr(
                "costbook_people_conflict_person",
                "name" to "Carla",
                "entries" to tr("costbook_entry_count", "count" to 3),
                "payments" to tr("costbook_payment_count", "count" to 1),
            ),
            conflictLine(carla, members),
        )
        val ben = peopleConflictsOf(conflict(benRow)).single()
        assertTrue(conflictLine(ben, members).startsWith("Ben"))
    }

    @Test
    fun archivingWhoCannotBeLeftOutKeepsThemInTheBookClosedToNewEntries() {
        val conflicts = peopleConflictsOf(conflict(carlaRow, benRow))
        val withoutThem = removePersonFrom(removePersonFrom(bookFormOf(trip), "o:p1"), "m:u2")
        val kept = archiveConflicting(withoutThem, conflicts, members)
        assertTrue(kept.ownPeople)
        assertEquals(setOf("u1", "u2", "p1", "p2"), kept.people.map { it.userId.ifEmpty { it.participantId } }.toSet())
        assertTrue(kept.people.first { it.participantId == "p1" }.archived)
        assertTrue(kept.people.first { it.userId == "u2" }.archived)
        assertFalse(kept.people.first { it.userId == "u1" }.archived)
        assertEquals("Carla", kept.people.first { it.participantId == "p1" }.name)
    }

    @Test
    fun anOrdinaryBookTurnsIntoAGroupBookToKeepThePeopleItsEntriesHave() {
        val conflicts = peopleConflictsOf(conflict(carlaRow))
        val kept = archiveConflicting(BookForm(name = "Haushalt"), conflicts, members)
        assertTrue(kept.ownPeople)
        assertEquals(listOf("u1", "u2", ""), kept.people.map { it.userId })
        assertTrue(kept.people.last().archived)
    }

    // --- the view ---

    @Test
    fun theViewOfAnOrdinaryBookOffersTheModeAndNothingElseToPick() {
        val view = bookPeopleView(BookForm(name = "Haushalt"), members, null, hasEntries = false, wasGroup = false, conflicts = emptyList())
        assertFalse(view.own)
        assertEquals(tr("costbook_people_household_hint"), view.modeHint)
        assertEquals(listOf(false, false), view.members.map { it.ticked })
        assertEquals(emptyList(), view.outside)
        assertNull(view.archivedHint)
        assertNull(view.entriesHint)
    }

    @Test
    fun theViewOfAGroupBookShowsMembersOutsidePeopleAndTheirArchiveButtons() {
        val form = bookFormOf(trip)
        val view =
            bookPeopleView(form, members, null, hasEntries = true, wasGroup = true, conflicts = listOf("Carla (3 Einträge, 1 Zahlung)"))
        assertTrue(view.own)
        assertEquals(listOf(true, true), view.members.map { it.ticked })
        assertEquals(tr("costbook_people_archive_person", "name" to "Anna"), view.members.first().archiveLabel)
        assertEquals(listOf("Carla", "Dario"), view.outside.map { it.name })
        assertEquals(listOf(false, true), view.outside.map { it.archived })
        assertEquals(tr("costbook_people_restore_person", "name" to "Dario"), view.outside.last().archiveLabel)
        assertEquals(tr("costbook_people_remove_person", "name" to "Carla"), view.outside.first().removeLabel)
        assertEquals(tr("costbook_people_count", "count" to 4), view.count)
        assertEquals(tr("costbook_people_archived_hint"), view.archivedHint)
        assertNull(view.entriesHint)
        assertEquals(listOf("Carla (3 Einträge, 1 Zahlung)"), view.conflicts)
    }

    @Test
    fun anOrdinaryBookWithEntriesTellsThatTheirPeopleMustBeInTheGroup() {
        val form = ownPeopleOf(BookForm(name = "Haushalt"), members)
        val view = bookPeopleView(form, members, null, hasEntries = true, wasGroup = false, conflicts = emptyList())
        assertEquals(tr("costbook_people_has_entries"), view.entriesHint)
    }

    @Test
    fun theServersWordOnThePeopleWinsOverTheLocalCheck() {
        val form = ownPeopleOf(BookForm(), emptyList())
        assertEquals("Nein", bookPeopleView(form, members, "Nein", hasEntries = false, wasGroup = false, conflicts = emptyList()).error)
        assertEquals(
            tr("costbook_people_min"),
            bookPeopleView(form, members, null, hasEntries = false, wasGroup = false, conflicts = emptyList()).error,
        )
    }

    // --- the store ---

    private fun serveBooks(group: Boolean = true) {
        server.costsPeopleHousehold()
        server.on("GET", "/api/v1/cost-books", page(costBook("b1", "Haushalt", group = false, participants = HOUSEHOLD_PEOPLE)))
        if (group) {
            server.on("GET", "/api/v1/cost-books/g1", costBook("g1", "Reise", split = "equal", group = true, participants = GROUP_PEOPLE))
        } else {
            server.on("GET", "/api/v1/cost-books/b1", costBook("b1", "Haushalt"))
        }
    }

    private fun names(array: JsonArray): List<String?> = array.map { it.jsonObject["name"]?.jsonPrimitive?.content }

    @Test
    fun aNewBookOfAServerThatKnowsGroupsOffersThePeopleSection() =
        runTest {
            serveBooks()
            val store = BookEditStore(app, null)
            val state = store.await { it.peopleSupported }
            assertEquals(listOf("u1", "u2"), state.members.map { it.value })
            val view = store.view(BookForm())
            assertNotNull(view.people)
            assertEquals(listOf("ownership", "equal", "none"), view.splits.map { it.value })
            assertEquals(listOf("equal", "none"), store.view(BookForm(ownPeople = true)).splits.map { it.value })
            settle()
            store.close()
        }

    @Test
    fun aNewBookOfAnOldServerHasNoPeopleSectionAndIsSentAsBefore() =
        runTest {
            server.costsHousehold()
            server.on("POST", "/api/v1/cost-books", costBook("n1", "Ferien"), HttpStatusCode.Created)
            val store = BookEditStore(app, null)
            settle()
            assertFalse(store.value.peopleSupported)
            assertNull(store.view(BookForm()).people)
            store.save(BookForm(name = "Ferien", defaultSplitMode = "equal", ownPeople = true))
            store.await { it.savedId != null }
            assertNull(server.requestsTo("POST", "/api/v1/cost-books").single().json["participants"])
            settle()
            store.close()
        }

    @Test
    fun aServerThatCannotBeAskedWhetherItKnowsGroupsSaysSo() =
        runTest {
            server.onError("GET", "/api/v1/cost-books", HttpStatusCode.InternalServerError, "internal")
            val store = BookEditStore(app, null)
            assertNotNull(store.await { it.error != null }.error)
            assertFalse(store.value.peopleSupported)
            settle()
            store.close()
        }

    @Test
    fun aGroupBookIsCreatedWithItsPeopleAndWithoutAnOwnershipSplit() =
        runTest {
            serveBooks()
            server.on(
                "POST",
                "/api/v1/cost-books",
                costBook("n1", "Reise", group = true, participants = GROUP_PEOPLE),
                HttpStatusCode.Created,
            )
            val store = BookEditStore(app, null)
            store.await { it.peopleSupported }
            var form = store.setOwnPeople(BookForm(name = " Reise ", defaultSplitMode = "ownership"), true)
            form = store.addOutside(form, "Carla")
            form = store.toggleMember(form, "u2")
            store.save(form)
            assertEquals("n1", store.await { it.savedId != null }.savedId)
            val body = server.requestsTo("POST", "/api/v1/cost-books").single().json
            assertEquals("Reise", body.getValue("name").jsonPrimitive.content)
            assertEquals("equal", body.getValue("defaultSplitMode").jsonPrimitive.content)
            val sent = body.getValue("participants").jsonArray
            assertEquals(2, sent.size)
            assertEquals(
                "u1",
                sent[0]
                    .jsonObject
                    .getValue("userId")
                    .jsonPrimitive.content,
            )
            assertEquals(listOf(null, "Carla"), names(sent))
            settle()
            store.close()
        }

    @Test
    fun anOrdinaryBookIsCreatedWithoutPeople() =
        runTest {
            serveBooks()
            server.on(
                "POST",
                "/api/v1/cost-books",
                costBook("n1", "Wohnung", group = false, participants = HOUSEHOLD_PEOPLE),
                HttpStatusCode.Created,
            )
            val store = BookEditStore(app, null)
            store.await { it.peopleSupported }
            store.save(BookForm(name = "Wohnung", defaultSplitMode = "ownership"))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/cost-books").single().json
            assertNull(body["participants"])
            assertEquals("ownership", body.getValue("defaultSplitMode").jsonPrimitive.content)
            settle()
            store.close()
        }

    @Test
    fun aGroupBookWithTooFewPeopleIsRefusedBeforeTheServer() =
        runTest {
            serveBooks()
            val store = BookEditStore(app, null)
            store.await { it.peopleSupported }
            val form = store.toggleMember(store.toggleMember(store.setOwnPeople(BookForm(name = "Reise"), true), "u1"), "u2")
            store.save(form)
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("costbook_people_min"), state.fieldErrors["participants"])
            assertTrue(server.requestsTo("POST", "/api/v1/cost-books").isEmpty())
            assertEquals(tr("costbook_people_min"), store.view(form).people?.error)
            settle()
            store.close()
        }

    @Test
    fun savingAGroupBookAsItWasSendsNothing() =
        runTest {
            serveBooks()
            val store = BookEditStore(app, "g1")
            val form = assertNotNull(store.await { it.initial != null && !it.loading }.initial)
            assertTrue(form.ownPeople)
            assertEquals(4, form.people.size)
            store.save(form)
            store.await { it.savedId != null }
            assertTrue(server.requestsTo("PUT", "/api/v1/cost-books/g1/participants").isEmpty())
            assertTrue(server.requestsTo("PATCH", "/api/v1/cost-books/g1").isEmpty())
            settle()
            store.close()
        }

    @Test
    fun changingThePeopleOfAGroupBookReplacesTheListAndRenamesAgainstItsAnswer() =
        runTest {
            serveBooks()
            val changed = costBook("g1", "Reise", split = "equal", group = true, participants = GROUP_PEOPLE)
            server.on("PUT", "/api/v1/cost-books/g1/participants", changed)
            server.on(
                "PATCH",
                "/api/v1/cost-books/g1",
                costBook("g1", "Ferien", split = "equal", group = true, participants = GROUP_PEOPLE),
            )
            val store = BookEditStore(app, "g1")
            val form = assertNotNull(store.await { it.initial != null && !it.loading }.initial)
            store.save(store.renameOutside(store.addOutside(form, "Emil"), "o:p1", "Carlotta").copy(name = "Ferien"))
            store.await { it.savedId != null }
            val put = server.requestsTo("PUT", "/api/v1/cost-books/g1/participants").single().json
            val sent = put.getValue("participants").jsonArray
            assertEquals(listOf(null, null, "Carlotta", "Dario", "Emil"), names(sent))
            assertEquals(
                "p1",
                sent[2]
                    .jsonObject
                    .getValue("participantId")
                    .jsonPrimitive.content,
            )
            assertEquals(
                "true",
                sent[3]
                    .jsonObject
                    .getValue("archived")
                    .jsonPrimitive.content,
            )
            val patch = server.requestsTo("PATCH", "/api/v1/cost-books/g1").single().json
            assertEquals(setOf("name"), patch.keys)
            settle()
            store.close()
        }

    @Test
    fun makingAGroupBookOrdinaryAgainSendsAnEmptyList() =
        runTest {
            serveBooks()
            server.on("PUT", "/api/v1/cost-books/g1/participants", costBook("g1", "Reise", group = false, participants = HOUSEHOLD_PEOPLE))
            val store = BookEditStore(app, "g1")
            val form = assertNotNull(store.await { it.initial != null && !it.loading }.initial)
            store.save(store.setOwnPeople(form, false))
            store.await { it.savedId != null }
            val put = server.requestsTo("PUT", "/api/v1/cost-books/g1/participants").single().json
            assertEquals(JsonArray(emptyList()), put.getValue("participants"))
            settle()
            store.close()
        }

    @Test
    fun peopleThatEntriesNeedAreNamedAndKeptClosedToNewEntriesOnTheNextTry() =
        runTest {
            serveBooks()
            server.onError(
                "PUT",
                "/api/v1/cost-books/g1/participants",
                HttpStatusCode.Conflict,
                "conflict",
                details = """{"people":[$CARLA]}""",
            )
            val store = BookEditStore(app, "g1")
            val form = assertNotNull(store.await { it.initial != null && !it.loading }.initial)
            val without = store.removePerson(form, "o:p1")
            store.save(without)
            val state = store.await { !it.saving && it.conflicts.isNotEmpty() }
            assertNull(state.error)
            assertEquals(1, state.conflicts.size)
            assertTrue(state.conflicts.single().startsWith("Carla"))
            assertEquals(state.conflicts, store.view(without).people?.conflicts)

            val kept = store.archiveConflicting(without)
            assertTrue(store.value.conflicts.isEmpty())
            assertTrue(kept.people.first { it.participantId == "p1" }.archived)
            server.on(
                "PUT",
                "/api/v1/cost-books/g1/participants",
                costBook("g1", "Reise", split = "equal", group = true, participants = GROUP_PEOPLE),
            )
            store.save(kept)
            store.await { it.savedId != null }
            val sent =
                server
                    .requestsTo("PUT", "/api/v1/cost-books/g1/participants")
                    .last()
                    .json
                    .getValue("participants")
                    .jsonArray
            val carla = sent.map { it.jsonObject }.first { it["participantId"]?.jsonPrimitive?.content == "p1" }
            assertEquals("true", carla.getValue("archived").jsonPrimitive.content)
            settle()
            store.close()
        }

    @Test
    fun theServersWordOnTheListOfPeopleShowsAtTheSection() =
        runTest {
            serveBooks()
            server.onError(
                "PUT",
                "/api/v1/cost-books/g1/participants",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":[],"fieldErrors":{"participants":["Eine Person kommt doppelt vor"]}}}""",
            )
            val store = BookEditStore(app, "g1")
            val form = assertNotNull(store.await { it.initial != null && !it.loading }.initial)
            store.save(store.addOutside(form, "Emil"))
            val state = store.await { !it.saving && it.fieldErrors.isNotEmpty() }
            assertEquals("Eine Person kommt doppelt vor", state.fieldErrors["participants"])
            assertEquals("Eine Person kommt doppelt vor", store.view(form).people?.error)
            settle()
            store.close()
        }

    @Test
    fun aBookOfAnOldServerIsEditedAsBeforeAndNeverGetsPeople() =
        runTest {
            serveBooks(group = false)
            server.on("PATCH", "/api/v1/cost-books/b1", costBook("b1", "Wohnung"))
            val store = BookEditStore(app, "b1")
            val form = assertNotNull(store.await { it.initial != null && !it.loading }.initial)
            assertFalse(store.value.peopleSupported)
            assertNull(store.view(form).people)
            store.save(form.copy(name = "Wohnung", ownPeople = true))
            store.await { it.savedId != null }
            assertTrue(server.requestsTo("PUT", "/api/v1/cost-books/b1/participants").isEmpty())
            val patch: JsonObject = server.requestsTo("PATCH", "/api/v1/cost-books/b1").single().json
            assertEquals(setOf("name"), patch.keys)
            settle()
            store.close()
        }

    @Test
    fun theListMarksGroupBooksAndNamesTheirPeople() =
        runTest {
            server.costsPeopleHousehold()
            val store = CostBooksStore(app)
            val state = store.await { !it.loading }
            val row = state.open.first { it.id == "g1" }
            assertTrue(row.group)
            assertEquals("Anna, Ben, Carla (extern), Dario (extern, archiviert)", row.people)
            assertFalse(state.open.first { it.id == "b1" }.group)
            assertNull(state.open.first { it.id == "b1" }.people)
            settle()
            store.close()
        }

    private companion object {
        const val CARLA = """{"userId":null,"participantId":"p1","name":"Carla","entryCount":3,"settlementCount":1}"""
    }
}
