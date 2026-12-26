package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.feature.budgets.BudgetsStore
import ch.orellbuehler.hauswart.feature.contacts.ContactDetailStore
import ch.orellbuehler.hauswart.feature.contacts.ContactEditStore
import ch.orellbuehler.hauswart.feature.contacts.ContactForm
import ch.orellbuehler.hauswart.feature.contacts.ContactsListStore
import ch.orellbuehler.hauswart.feature.contactsync.PhoneContactPrefs
import ch.orellbuehler.hauswart.feature.contactsync.PhoneContactSync
import ch.orellbuehler.hauswart.feature.costbooks.CostBooksStore
import ch.orellbuehler.hauswart.feature.costs.BalancesStore
import ch.orellbuehler.hauswart.feature.costs.CostDetailStore
import ch.orellbuehler.hauswart.feature.costs.CostsReportStore
import ch.orellbuehler.hauswart.feature.costs.SettlementEditStore
import ch.orellbuehler.hauswart.feature.costs.costBook
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.costs.listKey
import ch.orellbuehler.hauswart.feature.docs.DocEditStore
import ch.orellbuehler.hauswart.feature.docs.DocForm
import ch.orellbuehler.hauswart.feature.docs.DocViewStore
import ch.orellbuehler.hauswart.feature.docs.DocsListStore
import ch.orellbuehler.hauswart.feature.documents.DocumentsListStore
import ch.orellbuehler.hauswart.feature.emergency.EmergencyStore
import ch.orellbuehler.hauswart.feature.inbox.InboxStore
import ch.orellbuehler.hauswart.feature.insurance.InsuranceDetailStore
import ch.orellbuehler.hauswart.feature.insurance.InsuranceListStore
import ch.orellbuehler.hauswart.feature.inventory.contactJson
import ch.orellbuehler.hauswart.feature.recurring.RecurringListStore
import ch.orellbuehler.hauswart.feature.search.SearchStore
import ch.orellbuehler.hauswart.feature.tasks.page
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Contacts, documentation, insurance, the emergency page, search and the rest of the costs: they open without a connection from what a
 * pass of the replica kept (the second app has the folder of the first and no connection at all), and the actions of these areas that
 * wait in the outbox are sent once when the connection is back.
 */
class ReplicaRestTest {
    private val first = TestApp()
    private val second by lazy { TestApp(offlineDirectory = first.offlineDirectory, settings = first.settings, secure = first.secure) }

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() {
        second.close()
        first.close()
    }

    private suspend fun copyThenGoOffline(prepare: ReplicaWorld.() -> Unit = {}) {
        ReplicaWorld(first).apply(prepare).publish()
        first.app.replica.syncAndAwait()
        assertTrue(first.app.replica.state.value.firstCopyDone)
        second.offline = true
    }

    /** A request still in flight when a test ends would resume on the main dispatcher of the next one: let them end first. */
    private fun test(body: suspend TestScope.() -> Unit) =
        runTest {
            // signing in starts a pass on the main dispatcher: not before the test has set it
            first.signIn()
            body()
            quiet()
        }

    /** Waits until no pass of the replicas and no send of the outbox is under way (their requests would resume in the next test). */
    private suspend fun quiet() {
        first.app.replica.idle()
        second.app.replica.idle()
        first.awaitUntil {
            first.app.outbox.state.value.sending
                .isEmpty() &&
                second.app.outbox.state.value.sending
                    .isEmpty()
        }
    }

    private fun String?.filled() = assertTrue(orEmpty().isNotBlank(), "an offline text is shown")

    @Test
    fun contactsDocumentationInsuranceAndTheEmergencyPageOpenFromTheCopy() =
        test {
            copyThenGoOffline()
            val contacts = ContactsListStore(second.app)
            val list = contacts.await { !it.loading }
            assertNull(list.error)
            assertEquals(1, list.total)
            list.offlineText.filled()
            val contact = ContactDetailStore(second.app, "k1")
            val detail = contact.await { !it.loading }
            assertNull(detail.error)
            assertNotNull(detail.contact)
            detail.offlineText.filled()
            val docs = DocsListStore(second.app)
            val pages = docs.await { it.loaded }
            assertNull(pages.error)
            assertEquals(1, pages.shown)
            pages.offlineText.filled()
            val page = DocViewStore(second.app, "boiler")
            val shown = page.await { !it.loading }
            assertNull(shown.error)
            shown.offlineText.filled()
            val insurance = InsuranceListStore(second.app)
            val policies = insurance.await { !it.loading }
            assertNull(policies.error)
            assertTrue(policies.hasAny)
            policies.offlineText.filled()
            val policy = InsuranceDetailStore(second.app, "ins1")
            val policyState = policy.await { !it.loading }
            assertNull(policyState.error)
            policyState.offlineText.filled()
            val emergency = EmergencyStore(second.app)
            val card = emergency.await { !it.loading }
            assertNull(card.error)
            card.offlineText.filled()
            listOf(contacts, contact, docs, page, insurance, policy, emergency).forEach { it.close() }
        }

    @Test
    fun theRestOfTheCostsOpenFromTheCopy() =
        test {
            copyThenGoOffline { today = Dates.today("Europe/Zurich") }
            val books = CostBooksStore(second.app)
            val booksState = books.await { !it.loading }
            assertNull(booksState.error, "booksState")
            booksState.offlineText.filled()
            val budgets = BudgetsStore(second.app)
            val budgetsState = budgets.await { !it.loading }
            assertNull(budgetsState.error, "budgetsState")
            budgetsState.offlineText.filled()
            val recurring = RecurringListStore(second.app)
            val recurringState = recurring.await { !it.loading }
            assertNull(recurringState.error, "recurringState")
            recurringState.offlineText.filled()
            val inbox = InboxStore(second.app)
            val inboxState = inbox.await { !it.loading }
            assertNull(inboxState.error, "inboxState")
            inboxState.offlineText.filled()
            val balances = BalancesStore(second.app, "b1")
            val balancesState = balances.await { !it.loading }
            assertNull(balancesState.error, "balancesState")
            balancesState.offlineText.filled()
            assertTrue(balancesState.people.isNotEmpty())
            val report = CostsReportStore(second.app, "b1", 2026)
            val reportState = report.await { !it.loading }
            assertNull(reportState.error, "reportState")
            reportState.offlineText.filled()
            val entry = CostDetailStore(second.app, "e1")
            val entryState = entry.await { !it.loading }
            assertNull(entryState.error, "entryState")
            assertNotNull(entryState.cost)
            entryState.offlineText.filled()
            val documents = DocumentsListStore(second.app)
            val documentsState = documents.await { !it.loading }
            assertNull(documentsState.error, "documentsState")
            documentsState.offlineText.filled()
            listOf(books, budgets, recurring, inbox, balances, report, entry, documents).forEach { it.close() }
        }

    @Test
    fun theSearchFindsWhatTheCopyHasWhenThereIsNoConnection() =
        test {
            copyThenGoOffline()
            val store = SearchStore(second.app)
            store.setQuery("oiler")
            val state = store.await { it.total > 0 }
            assertNull(state.error)
            assertTrue(!state.needsConnection)
            assertTrue(state.groups.any { group -> group.type == "page" && group.hits.any { it.title == "Boiler" } })
            state.offlineText.filled()
            store.close()
        }

    @Test
    fun theContactsOfThePhoneAreNeverPlannedFromTheCopy() =
        test {
            copyThenGoOffline()
            PhoneContactPrefs(second.settings).setChosen("k1", true)
            assertNull(PhoneContactSync(second.app).plan())
            assertTrue(second.requests.none { it.path.endsWith("/contacts") })
        }

    @Test
    fun theDocumentsOfOnePersonAreNeverShownToAnotherOnTheSameDevice() =
        test {
            copyThenGoOffline()
            second.app.session.signOut()
            second.app.session.signIn(
                "hw_other",
                User(
                    id = "u2",
                    username = "ben",
                    displayName = "Ben",
                    role = "member",
                    locale = "de",
                ),
            )
            val documents = DocumentsListStore(second.app)
            val state = documents.await { !it.loading }
            assertTrue(state.rows.isEmpty())
            val inbox = InboxStore(second.app)
            val inboxState = inbox.await { !it.loading }
            assertTrue(inboxState.groups.isEmpty())
            assertNotNull(inboxState.error)
            documents.close()
            inbox.close()
        }

    @Test
    fun aNewContactEnteredOfflineWaitsAndIsSentOnceWhenTheConnectionIsBack() =
        test {
            copyThenGoOffline()
            val store = ContactEditStore(second.app, null)
            val form = ContactForm(name = "Electrician", kind = "installer")
            store.await { it.initial != null }
            store.save(form)
            val saved = store.await { it.queued || it.error != null }
            assertNull(saved.error)
            assertTrue(saved.queued)
            assertEquals(1, second.app.outbox.pendingCount)
            val list = ContactsListStore(second.app)
            assertEquals(
                1,
                list
                    .await { it.pending.rows.isNotEmpty() }
                    .pending.rows.size,
            )
            assertEquals(false, list.value.showEmpty)

            ReplicaWorld(second).publish()
            second.on("POST", "/api/v1/contacts", contactJson("k9", "Electrician"), HttpStatusCode.Created)
            second.offline = false
            second.app.outbox.sendUntil { it.items.isEmpty() }
            val sent = second.requestsTo("POST", "/api/v1/contacts").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals("Electrician", sent.json["name"]?.jsonPrimitive?.content)
            list.await { it.pending.rows.isEmpty() }
            list.close()
            store.close()
        }

    @Test
    fun aNewPageEnteredOfflineWaitsAndIsSentOnceWhenTheConnectionIsBack() =
        test {
            copyThenGoOffline()
            val store = DocEditStore(second.app, null, "general", "", "", "")
            store.await { !it.loading }
            store.save(DocForm("Water shut-off", "general", "", "", false, false, "Valve in the cellar"))
            val saved = store.await { it.queued || it.error != null }
            assertNull(saved.error)
            assertTrue(saved.queued)
            assertEquals(1, second.app.outbox.pendingCount)

            ReplicaWorld(second).publish()
            second.on("POST", "/api/v1/pages", """{"slug":"water-shut-off"}""", HttpStatusCode.Created)
            second.offline = false
            second.app.outbox.sendUntil { it.items.isEmpty() }
            val sent = second.requestsTo("POST", "/api/v1/pages").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals("Water shut-off", sent.json["title"]?.jsonPrimitive?.content)
            store.close()
        }

    @Test
    fun aPaymentEnteredOfflineWaitsOnTheBalancesAndIsSentOnceWithItsKeyInTheBody() =
        test {
            copyThenGoOffline()
            val store = SettlementEditStore(second.app, null, "u2", "u1", "21.25", "b1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            store.save(form)
            val saved = store.await { it.queued || it.error != null }
            assertNull(saved.error)
            assertTrue(saved.queued)
            val balances = BalancesStore(second.app, "b1")
            val waiting = balances.await { it.pending.rows.isNotEmpty() }
            assertEquals(tr("m_balances_payment_waiting", "count" to 1), waiting.pendingNote)

            val itemKey =
                second.app.outbox.state.value.items
                    .single()
                    .key
            ReplicaWorld(second).publish()
            second.on(
                "POST",
                "/api/v1/settlements",
                ch.orellbuehler.hauswart.feature.costs
                    .settlement("s9"),
                HttpStatusCode.Created,
            )
            second.offline = false
            second.app.outbox.sendUntil { it.items.isEmpty() }
            val sent = second.requestsTo("POST", "/api/v1/settlements").single()
            assertTrue(itemKey.length >= 8)
            assertEquals(itemKey, sent.json["idempotencyKey"]?.jsonPrimitive?.content)
            assertEquals(itemKey, sent.headers["idempotency-key"])
            assertEquals("21.25", form.amount)
            balances.close()
            store.close()
        }

    @Test
    fun aPaymentTheServerRefusesAfterItWasQueuedStaysOnTheBalancesWithItsReason() =
        test {
            copyThenGoOffline()
            val store = SettlementEditStore(second.app, null, "u1", "u2", "5", "b1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            store.save(form)
            store.await { it.queued }
            ReplicaWorld(second).publish()
            second.onError(
                "POST",
                "/api/v1/settlements",
                HttpStatusCode.Forbidden,
                "forbidden",
                details = """{"code":"settlement_receiver_only"}""",
            )
            second.offline = false
            second.app.outbox.sendUntil { it.items.any { item -> item.status == STATUS_REJECTED } }
            val item =
                second.app.outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, item.status)
            assertEquals(tr("settlement_receiver_only"), rejectionTextOf(item))
            store.close()
        }

    @Test
    fun aCostMarkedReviewedOfflineWaitsAndIsSentOnce() =
        test {
            ReplicaWorld(first).apply { extend = { it.on("GET", "/api/v1/costs/e1", costEntry("e1", reviewNeeded = true)) } }.publish()
            first.app.replica.syncAndAwait()
            second.offline = true
            val store = CostDetailStore(second.app, "e1")
            store.await { it.cost != null }
            store.markReviewed()
            val waiting = store.await { it.reviewWaiting }
            assertTrue(waiting.reviewWaiting)
            assertEquals(1, second.app.outbox.pendingCount)

            ReplicaWorld(second).apply { extend = { it.on("GET", "/api/v1/costs/e1", costEntry("e1", reviewNeeded = false)) } }.publish()
            second.on("POST", "/api/v1/costs/e1/review", costEntry("e1"))
            second.offline = false
            second.app.outbox.sendUntil { it.items.isEmpty() }
            assertEquals(1, second.requestsTo("POST", "/api/v1/costs/e1/review").size)
            store.close()
        }

    private val suggestion =
        """{"kind":"cost","id":"s1","status":"pending","acceptedEntityId":null,"createdAt":"2026-11-01T00:00:00.000Z",
        "updatedAt":"2026-11-01T00:00:00.000Z","payload":{"source":"finance_transaction","date":"2026-11-10","amountMinor":4250,
        "currency":"CHF","title":"Example Shop","payee":"Example Shop","category":"groceries","url":null,"assetId":null,"bookId":null}}"""

    /** The inbox on the device without a connection, with the suggestion `s1` dismissed and waiting. */
    private suspend fun dismissedOffline(): InboxStore {
        val kept =
            """{"items":[{"kind":"kept","level":"user","available":true,"capabilities":["categories"],"configured":true,"enabled":true,
            "baseUrl":null,"allowInsecureTls":false,"config":{},"status":"ok","lastError":null,"lastOkAt":null,"lastCheckedAt":null,
            "consecutiveFailures":0}],"nextCursor":null}"""
        ReplicaWorld(first)
            .apply {
                extend = {
                    it.on("GET", "/api/v1/integrations", kept)
                    it.on("GET", "/api/v1/finance/suggestions", page(suggestion))
                }
            }.publish()
        first.app.replica.syncAndAwait()
        second.offline = true
        val store = InboxStore(second.app)
        val before = store.await { !it.loading && it.groups.isNotEmpty() }
        assertEquals(1, before.groups.sumOf { it.items.size })
        store.dismiss("s1")
        // the notice comes once the dismissal is kept and the first try got no answer: only then the connection may come back
        store.await { it.groups.isEmpty() && it.notice != null }
        assertEquals(1, second.app.outbox.pendingCount)
        return store
    }

    @Test
    fun aSuggestionDismissedOfflineLeavesTheInboxAndIsSentOnce() =
        test {
            val store = dismissedOffline()
            second.on("POST", "/api/v1/finance/suggestions/s1/dismiss", suggestion)
            second.offline = false
            second.app.outbox.sendUntil { it.items.isEmpty() }
            assertEquals(1, second.requestsTo("POST", "/api/v1/finance/suggestions/s1/dismiss").size)
            store.close()
        }

    @Test
    fun aDismissalAnsweredWithAConflictIsRefusedOnceInTheWordsOfTheOnlinePath() =
        test {
            val store = dismissedOffline()
            second.onError(
                "POST",
                "/api/v1/finance/suggestions/s1/dismiss",
                HttpStatusCode.Conflict,
                "conflict",
                message = "Suggestion was already decided",
                details = """{"code":"suggestion_decided"}""",
            )
            second.offline = false
            second.app.outbox.sendUntil { it.items.any { item -> item.status == STATUS_REJECTED } }
            val item =
                second.app.outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, item.status)
            assertEquals(tr("finance_conflict"), rejectionTextOf(item))
            // refused is final: it is not tried again behind the person's back
            second.app.outbox.sendNow()
            quiet()
            assertEquals(1, second.requestsTo("POST", "/api/v1/finance/suggestions/s1/dismiss").size)
            store.close()
        }

    @Test
    fun aDismissalOfASuggestionThatIsGoneIsRefusedOnce() =
        test {
            val store = dismissedOffline()
            second.onError("POST", "/api/v1/finance/suggestions/s1/dismiss", HttpStatusCode.NotFound, "not_found")
            second.offline = false
            second.app.outbox.sendUntil { it.items.any { item -> item.status == STATUS_REJECTED } }
            val item =
                second.app.outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, item.status)
            assertEquals(tr("m_error_not_found"), rejectionTextOf(item))
            second.app.outbox.sendNow()
            quiet()
            assertEquals(1, second.requestsTo("POST", "/api/v1/finance/suggestions/s1/dismiss").size)
            store.close()
        }

    @Test
    fun aLedgerThatCouldNotBeRefreshedDoesNotMakeTheUnionOfAllBooksCurrent() =
        test {
            first.app.replica.budgetPerMinute = 100_000
            val world = ReplicaWorld(first)
            world.publish()
            first.app.replica.syncAndAwait()
            val unionKey = listKey("", 2026)
            val before =
                first.app.offline
                    .load(unionKey.name, unionKey.serializer)
                    ?.value
                    .orEmpty()
            assertTrue(before.none { it.id == "e3" })

            // the book b1 got an entry; its list cannot be fetched in this pass
            val newBooks = page(costBook("b1", "Haushalt", isDefault = true, entryCount = 3), costBook("b2", "Wohnung", entryCount = 1))
            world.extend = {
                it.on("GET", "/api/v1/cost-books", newBooks)
                it.onError("GET", "/api/v1/costs", HttpStatusCode.InternalServerError, "internal")
            }
            world.move("costs")
            first.app.replica.syncAndAwait()

            world.extend = {
                it.on("GET", "/api/v1/cost-books", newBooks)
                it.on(
                    "GET",
                    "/api/v1/costs",
                    page(
                        costEntry("e3", bookId = "b1", date = "2026-11-05"),
                        costEntry("e1", bookId = "b1"),
                        costEntry("e2", bookId = "b1", date = "2026-10-01"),
                    ),
                )
            }
            world.publish()
            first.app.replica.syncAndAwait()
            val after =
                first.app.offline
                    .load(unionKey.name, unionKey.serializer)
                    ?.value
                    .orEmpty()
            assertTrue(after.any { it.id == "e3" }, "the union was built again once the book could be read: ${after.map { it.id }}")
        }

    @Test
    fun anOlderServerStillGetsTheDirectCallsOfTheseAreas() =
        test {
            first.household(features = null)
            first.on("POST", "/api/v1/contacts", contactJson("k9", "Electrician"), HttpStatusCode.Created)
            val store = ContactEditStore(first.app, null)
            store.await { it.initial != null }
            store.save(ContactForm(name = "Electrician", kind = "installer"))
            store.await { it.savedId != null }
            assertEquals(1, first.requestsTo("POST", "/api/v1/contacts").size)
            assertEquals(0, first.app.outbox.pendingCount)
            store.close()
        }
}
