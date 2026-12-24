package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestShareAmountsItem
import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.feature.costs.costBook
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.costs.entryParty
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.feature.costs.page
import ch.orellbuehler.hauswart.feature.costs.participant
import ch.orellbuehler.hauswart.feature.costs.participants
import ch.orellbuehler.hauswart.feature.receipts.formFields
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

@OptIn(ExperimentalCoroutinesApi::class)
class OutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox
    private val extra = mutableListOf<TestApp>()

    @AfterTest
    fun tearDown() {
        extra.forEach { it.app.background.cancel() }
        server.close()
    }

    private fun request(
        title: String,
        roomId: String? = null,
        financeSuggestionId: String? = null,
        notes: String? = null,
        payee: String? = null,
    ) = CostsCreateRequest(
        bookId = "b1",
        date = "2026-11-12",
        title = title,
        amountMinor = 500,
        currency = "CHF",
        category = "gifts",
        paidByUserId = "u1",
        splitMode = "equal",
        participantIds = listOf("u1", "u2"),
        roomId = roomId,
        financeSuggestionId = financeSuggestionId,
        notes = notes,
        payee = payee,
    )

    private suspend fun cost(
        title: String,
        key: String = newIdempotencyKey(),
        roomId: String? = null,
        financeSuggestionId: String? = null,
    ): OutboxItem {
        val id = assertNotNull(outbox.addCost(request(title, roomId, financeSuggestionId), key))
        return assertNotNull(outbox.itemOf(id))
    }

    private fun posts() = server.requestsTo("POST", "/api/v1/costs")

    private fun titles() =
        posts().map {
            it.json
                .getValue("title")
                .jsonPrimitive.content
        }

    private fun keys() =
        posts().map {
            it.json
                .getValue("idempotencyKey")
                .jsonPrimitive.content
        }

    /** Waits until the server received [count] posts and the run that sent them has dealt with the last one. */
    private suspend fun afterPosts(count: Int) {
        server.awaitUntil { posts().size >= count }
        outbox.state.awaitValue { it.sendingId == null }
    }

    private fun accept() = server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.Created)

    private val indexFile get() = Path(server.offlineDirectory, "outbox", "outbox.json")

    /** What the files set aside hold, oldest first. */
    private fun asides(): List<String> =
        OfflineFiles
            .list(Path(server.offlineDirectory, "outbox"))
            .filter { it.name.startsWith("outbox.unreadable") }
            .sortedBy { it.name }
            .mapNotNull { OfflineFiles.bytes(it)?.decodeToString() }

    private fun restart(
        users: Pair<String, User>? = null,
        sameStores: Boolean = true,
    ): TestApp {
        server.app.background.cancel()
        val again =
            if (sameStores) {
                TestApp(server.settings, server.secure, server.offlineDirectory)
            } else {
                TestApp(offlineDirectory = server.offlineDirectory).also {
                    it.signIn(
                        users?.first ?: "https://home.example.org",
                        users?.second ?: error("user"),
                    )
                }
            }
        extra += again
        return again
    }

    @Test
    fun itemsGoInTheOrderTheyWereMadeAndAnAnsweredOneIsGone() =
        runTest {
            cost("eins")
            cost("zwei")
            cost("drei")
            // 200 is the answer to a repeat of a request the server already booked
            server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.OK)
            outbox.sendNow()
            afterPosts(3)
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf("eins", "zwei", "drei"), titles())
            assertFalse(outbox.state.value.unreachable)
        }

    @Test
    fun theKeyIsTheOneOfCreationAndTheSameOnEveryRepeat() =
        runTest {
            val item = cost("eins", key = "key-from-the-form-1")
            server.on("POST", "/api/v1/costs", "<html>Service Unavailable</html>", HttpStatusCode.ServiceUnavailable)
            outbox.sendNow()
            afterPosts(1)
            assertEquals(1, outbox.state.value.items.size)
            assertEquals(
                STATUS_PENDING,
                outbox.state.value.items
                    .single()
                    .status,
            )
            assertTrue(outbox.state.value.unreachable)

            accept()
            outbox.sendNow()
            afterPosts(2)
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf(item.key, item.key), keys())
            assertEquals("key-from-the-form-1", item.key)
        }

    @Test
    fun theRunStopsAtTheFirstItemTheServerDoesNotAnswer() =
        runTest {
            cost("eins")
            cost("zwei")
            server.on("POST", "/api/v1/costs", "<html>Bad gateway</html>", HttpStatusCode.BadGateway)
            outbox.sendNow()
            afterPosts(1)
            server.awaitUntil { true }
            assertEquals(listOf("eins"), titles())
            assertEquals(2, outbox.state.value.items.size)
            assertTrue(
                outbox.state.value.items
                    .all { it.status == STATUS_PENDING },
            )
        }

    @Test
    fun noConnectionStopsTheRunToo() =
        runTest {
            cost("eins")
            server.offline = true
            outbox.sendNow()
            // unreachable is set by keeping the item already: the first attempt has ended when it was counted as a miss
            outbox.state.awaitValue { it.items.singleOrNull()?.misses == 1 && it.sendingId == null }
            assertTrue(outbox.state.value.unreachable)
            assertEquals(1, outbox.state.value.items.size)
            server.offline = false
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(1, posts().size)
        }

    @Test
    fun aTriggerWhileARunIsLeavingIsNotLost() =
        runTest {
            cost("eins")
            accept()
            val reached = CompletableDeferred<Unit>()
            val gate = CompletableDeferred<Unit>()
            var first = true
            outbox.runEnding = {
                if (first) {
                    first = false
                    reached.complete(Unit)
                    gate.await()
                }
            }
            outbox.sendNow()
            withContext(Dispatchers.Default) { withTimeout(60.seconds) { reached.await() } }
            // the run has looked at the outbox for the last time; what comes now is only for a trigger to take up
            cost("zwei")
            outbox.sendNow()
            server.awaitUntil { outbox.again }
            gate.complete(Unit)
            outbox.state.awaitValue { it.items.isEmpty() && it.sendingId == null }
            assertEquals(listOf("eins", "zwei"), titles())
        }

    @Test
    fun aCallerThatIsCancelledMidSendLeavesTheItemSettled() =
        runTest {
            cost("eins")
            accept()
            server.latencyMillis = 300
            val caller = launch(Dispatchers.Default) { outbox.sendAndCount() }
            server.awaitRequest("POST", "/api/v1/costs")
            caller.cancel()
            outbox.state.awaitValue { it.items.isEmpty() && it.sendingId == null }
            assertEquals(1, posts().size)
        }

    @Test
    fun aCancellationWhileTheOutcomeIsAppliedDoesNotLeaveTheItemSending() =
        runTest {
            cost("eins")
            accept()
            val caller = launch(Dispatchers.Default) { outbox.flush() }
            outbox.inSettle = {
                caller.cancel()
                delay(50)
            }
            outbox.sendNow()
            caller.join()
            outbox.state.awaitValue { it.items.isEmpty() && it.sendingId == null }
            assertTrue(
                outbox.state.value.sending
                    .isEmpty(),
            )
        }

    @Test
    fun waitingForLaterCountsOnlyWhatNeedsAnotherRun() =
        runTest {
            val seen = MutableStateFlow(emptyList<Int>())
            val job = launch(Dispatchers.Unconfined) { outbox.waitingForLater.collect { n -> seen.update { it + n } } }
            // an action that gets through online plans nothing
            accept()
            assertIs<Submitted.Sent>(outbox.submitCost(request("eins"), "write-ahead-1001"))
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf(0), seen.value)
            // no answer: it waits for a later run
            server.offline = true
            assertEquals(Submitted.Queued, outbox.submitCost(request("zwei"), "write-ahead-1002"))
            seen.awaitValue { it.last() == 1 }
            // a server error of its own that may pass: also waits for a later run, the answer being there or not
            server.offline = false
            server.onError("POST", "/api/v1/costs", HttpStatusCode.InternalServerError, "internal")
            outbox.sendNow()
            server.awaitUntil { posts().size >= 2 }
            outbox.state.awaitValue { it.sendingId == null && it.items.single().attempts == 1 }
            // gone once it got through
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            seen.awaitValue { it.last() == 0 && it.size >= 3 }
            job.cancel()
        }

    @Test
    fun aRetryAfterOfTheServerHoldsTheNextWaitAndLapsesWithTheItem() =
        runTest {
            val busy = cost("eins")
            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.Conflict,
                "conflict",
                "busy",
                """{"code":"idempotency_in_progress","retryAfterSeconds":7}""",
            )
            outbox.sendNow()
            server.awaitUntil { (outbox.lastWaitMs ?: 0L) > 6_000L }
            assertTrue(assertNotNull(outbox.lastWaitMs) in 6_000L..7_000L)
            assertEquals(STATUS_PENDING, assertNotNull(outbox.itemOf(busy.id)).status)
            // the item is gone: a wait that has nothing to do with it is not stretched
            assertEquals(Change.Done, outbox.discard(busy.id))
            cost("zwei")
            assertEquals(5_000L, outbox.lastWaitMs)
        }

    @Test
    fun aGatewayTimeoutIsNoAnswerEither() =
        runTest {
            cost("eins")
            server.on("POST", "/api/v1/costs", "<html>Gateway timeout</html>", HttpStatusCode.GatewayTimeout)
            outbox.sendNow()
            afterPosts(1)
            assertEquals(
                STATUS_PENDING,
                outbox.state.value.items
                    .single()
                    .status,
            )
            assertNull(
                outbox.state.value.items
                    .single()
                    .rejection,
            )
        }

    @Test
    fun aLoginPageOfAHotelNetworkIsNoAnswer() =
        runTest {
            cost("eins")
            server.on("POST", "/api/v1/costs", "<html><body>Please log in</body></html>")
            outbox.sendNow()
            afterPosts(1)
            assertEquals(
                STATUS_PENDING,
                outbox.state.value.items
                    .single()
                    .status,
            )
            assertTrue(outbox.state.value.unreachable)
        }

    @Test
    fun aRateLimitIsNoDecisionAboutTheItem() =
        runTest {
            cost("eins")
            server.onError("POST", "/api/v1/costs", HttpStatusCode.TooManyRequests, "rate_limited")
            outbox.sendNow()
            afterPosts(1)
            assertEquals(
                STATUS_PENDING,
                outbox.state.value.items
                    .single()
                    .status,
            )
        }

    @Test
    fun aRefusedItemIsKeptWithTheMessageAndDoesNotHoldUpTheNext() =
        runTest {
            val first = cost("kaputt")
            cost("gut")
            server.onBody(
                "POST",
                "/api/v1/costs",
                "kaputt",
                """{"error":{"code":"invalid_request","message":"Invalid","details":{"body":{"fieldErrors":{},"formErrors":["Titel fehlt"]}}}}""",
                HttpStatusCode.BadRequest,
            )
            accept()
            outbox.sendNow()
            afterPosts(2)
            outbox.state.awaitValue { it.items.size == 1 }
            val kept =
                outbox.state.value.items
                    .single()
            assertEquals(first.id, kept.id)
            assertEquals(STATUS_REJECTED, kept.status)
            assertEquals("invalid_request", kept.rejection?.code)
            assertEquals("Titel fehlt", kept.rejection?.message)
            assertEquals(listOf("kaputt", "gut"), titles())
            assertFalse(outbox.state.value.unreachable)

            // a later run leaves it alone until the person decides
            outbox.sendNow()
            server.awaitUntil { true }
            assertEquals(2, posts().size)
        }

    @Test
    fun retryingARefusedItemSendsItAgainWithTheSameKey() =
        runTest {
            val item = cost("eins")
            server.onError("POST", "/api/v1/costs", HttpStatusCode.Forbidden, "forbidden")
            outbox.sendNow()
            afterPosts(1)
            assertEquals(
                STATUS_REJECTED,
                outbox.state.value.items
                    .single()
                    .status,
            )
            assertEquals(Change.Gone, outbox.retry("o-unknown"))

            accept()
            assertEquals(Change.Done, outbox.retry(item.id))
            assertEquals(
                STATUS_PENDING,
                outbox.state.value.items
                    .single()
                    .status,
            )
            assertNull(
                outbox.state.value.items
                    .single()
                    .rejection,
            )
            outbox.sendNow()
            afterPosts(2)
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf(item.key, item.key), keys())
        }

    @Test
    fun changingARefusedItemKeepsItsKeyUnlessTheServerSaidItWasTakenByAnother() =
        runTest {
            val item = cost("eins")
            server.onError("POST", "/api/v1/costs", HttpStatusCode.BadRequest, "invalid_request")
            outbox.sendNow()
            afterPosts(1)
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins, besser")))
            val changed =
                outbox.state.value.items
                    .single()
            assertEquals(item.key, changed.key)
            assertEquals(STATUS_PENDING, changed.status)
            assertEquals(
                "eins, besser",
                changed.request
                    ?.getValue("title")
                    ?.jsonPrimitive
                    ?.content,
            )

            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.Conflict,
                "conflict",
                details = """{"code":"idempotency_key_reused"}""",
            )
            outbox.sendNow()
            afterPosts(2)
            val refused =
                outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, refused.status)
            assertEquals("idempotency_key_reused", refused.rejection?.detailCode)

            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins, nochmal")))
            val renewed =
                outbox.state.value.items
                    .single()
            assertNotEquals(item.key, renewed.key)
            assertTrue(renewed.key.length in 8..128)
            accept()
            outbox.sendNow()
            afterPosts(3)
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(renewed.key, keys().last())
        }

    @Test
    fun changingAnItemKeepsWhatTheFormsDoNotEditAndDropsADecidedSuggestion() =
        runTest {
            val item = cost("eins", roomId = "r1", financeSuggestionId = "s1")
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins, besser")))
            val kept =
                outbox.state.value.items
                    .single()
                    .request
                    .orEmpty()
            assertEquals("r1", kept.getValue("roomId").jsonPrimitive.content)
            assertEquals("s1", kept.getValue("financeSuggestionId").jsonPrimitive.content)
            assertEquals("eins, besser", kept.getValue("title").jsonPrimitive.content)

            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.Conflict,
                "conflict",
                details = """{"code":"suggestion_decided"}""",
            )
            outbox.sendNow()
            afterPosts(1)
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins, ohne bank")))
            val after =
                outbox.state.value.items
                    .single()
                    .request
                    .orEmpty()
            assertEquals("r1", after.getValue("roomId").jsonPrimitive.content)
            assertNull(after["financeSuggestionId"])
        }

    @Test
    fun anItemCannotBeChangedOrDiscardedWhileItIsOnItsWay() =
        runTest {
            val item = cost("eins")
            server.latencyMillis = 400
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.sendingId == item.id }
            assertEquals(Change.Gone, outbox.discard(item.id))
            assertEquals(Change.Gone, outbox.replaceCost(item.id, request("zu spaet")))
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf("eins"), titles())
        }

    @Test
    fun aDiscardedItemIsNeverSent() =
        runTest {
            val item = cost("eins")
            cost("zwei")
            assertEquals(Change.Done, outbox.discard(item.id))
            assertEquals(Change.Gone, outbox.discard(item.id))
            accept()
            outbox.sendNow()
            afterPosts(1)
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf("zwei"), titles())
        }

    @Test
    fun theItemsAreStillThereAfterARestartWithTheirKeysAndSendOnce() =
        runTest {
            val first = cost("eins")
            val second = cost("zwei")
            val again = restart()
            assertEquals(emptyList(), again.app.outbox.state.value.items)
            assertEquals(again.app.offlineOwner(), again.app.outbox.ensureLoaded())
            val items = again.app.outbox.state.value.items
            assertEquals(listOf(first.id, second.id), items.map { it.id })
            assertEquals(listOf(first.key, second.key), items.map { it.key })
            assertEquals(first.request, items.first().request)

            again.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.Created)
            again.app.outbox.sendNow()
            again.app.outbox.state
                .awaitValue { it.items.isEmpty() }
            val sent = again.requestsTo("POST", "/api/v1/costs")
            assertEquals(
                listOf(first.key, second.key),
                sent.map {
                    it.json
                        .getValue("idempotencyKey")
                        .jsonPrimitive.content
                },
            )

            val third = restart()
            third.app.outbox.ensureLoaded()
            assertTrue(
                third.app.outbox.state.value.items
                    .isEmpty(),
            )
        }

    @Test
    fun theFileHoldsTheVersionTheOwnerAndTheRequestWithoutTheKeyInIt() =
        runTest {
            val item = cost("eins")
            val text = assertNotNull(OfflineFiles.bytes(indexFile)).decodeToString()
            val file = Json.parseToJsonElement(text).jsonObject
            assertEquals(
                OUTBOX_VERSION,
                file
                    .getValue("version")
                    .jsonPrimitive.content
                    .toInt(),
            )
            assertEquals("https://home.example.org|u1", file.getValue("owner").jsonPrimitive.content)
            val stored =
                file
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals(item.key, stored.getValue("key").jsonPrimitive.content)
            assertEquals("cost", stored.getValue("kind").jsonPrimitive.content)
            val body = stored.getValue("request").jsonObject
            assertEquals("eins", body.getValue("title").jsonPrimitive.content)
            assertEquals(
                500,
                body
                    .getValue("amountMinor")
                    .jsonPrimitive.content
                    .toInt(),
            )
            assertNull(body["idempotencyKey"])
        }

    @Test
    fun aReceiptAndItsPictureSurviveARestartAndTheFileIsGoneOnceSent() =
        runTest {
            val bytes = byteArrayOf(1, 2, 3, 4)
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", bytes, "Tankstelle", "b1", "", "receipt-key-0001"))
            val blob = Path(server.offlineDirectory, "outbox", "$id.bin")
            assertTrue(SystemFileSystem.exists(blob))

            val again = restart()
            again.app.outbox.ensureLoaded()
            val item =
                again.app.outbox.state.value.items
                    .single()
            assertEquals(KIND_RECEIPT, item.kind)
            assertEquals("receipt-key-0001", item.key)
            assertEquals("beleg.jpg", item.receipt?.fileName)
            assertEquals(4L, item.receipt?.size)

            again.on("POST", "/api/v1/ai-tasks", """{"id":"t1"}""", HttpStatusCode.Created)
            again.app.outbox.sendNow()
            again.app.outbox.state
                .awaitValue { it.items.isEmpty() }
            val sent = again.requestsTo("POST", "/api/v1/ai-tasks").single()
            assertTrue("receipt-key-0001" in sent.body)
            assertTrue("Tankstelle" in sent.body)
            again.awaitUntil { !SystemFileSystem.exists(blob) }
        }

    @Test
    fun aReceiptWhosePictureIsGoneIsRefusedNotLost() =
        runTest {
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0002"))
            OfflineFiles.delete(Path(server.offlineDirectory, "outbox", "$id.bin"))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED }
            assertEquals(
                "file_missing",
                outbox.state.value.items
                    .single()
                    .rejection
                    ?.code,
            )
            assertTrue(server.requestsTo("POST", "/api/v1/ai-tasks").isEmpty())
        }

    @Test
    fun aRefusedReceiptSaysWhyInWords() =
        runTest {
            outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0003")
            server.onError(
                "POST",
                "/api/v1/ai-tasks",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"code":"corrupt_image"}""",
            )
            outbox.sendNow()
            outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED }
            val rejection =
                assertNotNull(
                    outbox.state.value.items
                        .single()
                        .rejection,
                )
            assertEquals("corrupt_image", rejection.detailCode)
            assertTrue(rejection.message.isNotBlank())
            assertNotEquals("invalid_request", rejection.message)
            assertEquals(
                tr("attach_error_corrupt"),
                rejectionTextOf(
                    outbox.state.value.items
                        .single(),
                ),
            )
        }

    private val ben = User(id = "u2", username = "ben", displayName = "Ben", role = "member", locale = "de")

    private fun blobOf(id: String) = Path(server.offlineDirectory, "outbox", "$id.bin")

    @Test
    fun aSessionThatEndsByItselfKeepsTheItemsAndTheSamePersonGetsThemBackAndTheyAreSent() =
        runTest {
            val item = cost("eins")
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0004"))
            app.signedOut()
            runCurrent()
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertNull(outbox.ensureLoaded())
            server.awaitUntil { true }
            assertTrue(SystemFileSystem.exists(indexFile))
            assertTrue(SystemFileSystem.exists(blobOf(id)))

            outbox.sendOnSignIn = true
            accept()
            server.on("POST", "/api/v1/ai-tasks", """{"id":"t1"}""", HttpStatusCode.Created)
            server.signIn()
            server.awaitUntil { !SystemFileSystem.exists(blobOf(id)) }
            assertEquals(listOf(item.key), keys())
            assertTrue("receipt-key-0004" in server.requestsTo("POST", "/api/v1/ai-tasks").single().body)
            outbox.state.awaitValue { it.items.isEmpty() }
        }

    @Test
    fun anotherPersonSigningInAfterTheSessionEndedDeletesTheItemsUnread() =
        runTest {
            cost("eins")
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0006"))
            app.signedOut()
            outbox.sendOnSignIn = true
            server.signIn(user = ben)
            assertEquals(app.offlineOwner(), outbox.ensureLoaded())
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            server.awaitUntil { !SystemFileSystem.exists(indexFile) && !SystemFileSystem.exists(blobOf(id)) }
            assertTrue(posts().isEmpty())
            assertTrue(server.requestsTo("POST", "/api/v1/ai-tasks").isEmpty())
        }

    @Test
    fun signingOutOnPurposeDiscardsTheItemsAndTheFiles() =
        runTest {
            cost("eins")
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0007"))
            assertTrue(SystemFileSystem.exists(indexFile))
            assertTrue(SystemFileSystem.exists(blobOf(id)))

            app.signOut()
            outbox.state.awaitValue { it.items.isEmpty() }
            server.awaitUntil { !SystemFileSystem.exists(indexFile) && !SystemFileSystem.exists(blobOf(id)) }
            assertNull(outbox.addCost(request("nach dem Abmelden"), newIdempotencyKey()))
        }

    @Test
    fun aSendThatIsOnItsWayWhenTheSessionEndsLeavesTheFilesAndNoStateBehind() =
        runTest {
            val item = cost("eins")
            server.latencyMillis = 300
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.sendingId != null }
            app.signedOut()
            outbox.state.awaitValue { it.items.isEmpty() && it.sendingId == null }
            server.awaitUntil { posts().size == 1 }
            server.latencyMillis = 0
            assertTrue(SystemFileSystem.exists(indexFile))

            server.signIn()
            assertEquals(app.offlineOwner(), outbox.ensureLoaded())
            assertEquals(
                listOf(item.key),
                outbox.state.value.items
                    .map { it.key },
            )
        }

    @Test
    fun aBare401OfAProxyIsNoAnswerAndEndsNothing() =
        runTest {
            cost("eins")
            server.on("POST", "/api/v1/costs", "<html>Authorization Required</html>", HttpStatusCode.Unauthorized)
            outbox.sendNow()
            afterPosts(1)
            assertNotNull(app.session.user)
            val kept =
                outbox.state.value.items
                    .single()
            assertEquals(STATUS_PENDING, kept.status)
            assertTrue(outbox.state.value.unreachable)
            assertTrue(SystemFileSystem.exists(indexFile))
        }

    @Test
    fun a401WithTheServersEnvelopeEndsTheSessionButNotTheItems() =
        runTest {
            val item = cost("eins")
            server.onError("POST", "/api/v1/costs", HttpStatusCode.Unauthorized, "unauthenticated")
            outbox.sendNow()
            server.awaitUntil { app.session.user == null }
            assertTrue(SystemFileSystem.exists(indexFile))

            server.signIn()
            assertEquals(app.offlineOwner(), outbox.ensureLoaded())
            val again =
                outbox.state.value.items
                    .single()
            assertEquals(item.key, again.key)
            assertEquals(STATUS_PENDING, again.status)
        }

    @Test
    fun anotherUserOnTheSameServerNeverGetsTheItems() =
        runTest {
            cost("eins")
            val ben = User(id = "u2", username = "ben", displayName = "Ben", role = "member", locale = "de")
            val other = restart(users = "https://home.example.org" to ben, sameStores = false)
            other.app.outbox.ensureLoaded()
            assertTrue(
                other.app.outbox.state.value.items
                    .isEmpty(),
            )
            other.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.Created)
            other.app.outbox.sendNow()
            other.awaitUntil { !SystemFileSystem.exists(indexFile) }
            assertTrue(other.requestsTo("POST", "/api/v1/costs").isEmpty())
        }

    @Test
    fun anotherServerNeverGetsTheItemsEither() =
        runTest {
            cost("eins")
            val anna = User(id = "u1", username = "anna", displayName = "Anna", role = "admin", locale = "de")
            val other = restart(users = "https://other.example.org" to anna, sameStores = false)
            other.app.outbox.ensureLoaded()
            assertTrue(
                other.app.outbox.state.value.items
                    .isEmpty(),
            )
            other.app.outbox.sendNow()
            other.awaitUntil { !SystemFileSystem.exists(indexFile) }
            assertTrue(other.requests.isEmpty())
        }

    @Test
    fun aFileOfAnotherVersionIsMovedAsideAndNeverOverwritten() =
        runTest {
            val old = """{"version":99,"owner":"https://home.example.org|u1","items":[{"id":"x","future":true}]}"""
            OfflineFiles.write(indexFile, old.encodeToByteArray())
            outbox.ensureLoaded()
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(OutboxWarning.SetAside, outbox.state.value.warning)
            assertEquals(listOf(old), asides())
            assertFalse(SystemFileSystem.exists(indexFile))

            cost("neu")
            assertEquals(listOf(old), asides())
            assertEquals(1, outbox.state.value.items.size)
        }

    @Test
    fun aDamagedFileIsMovedAsideToo() =
        runTest {
            OfflineFiles.write(indexFile, "{not json".encodeToByteArray())
            outbox.ensureLoaded()
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(listOf("{not json"), asides())
        }

    @Test
    fun aPictureNoItemNamesIsRemovedWhenTheOutboxIsRead() =
        runTest {
            cost("eins")
            val stray = Path(server.offlineDirectory, "outbox", "o-stray.bin")
            OfflineFiles.write(stray, byteArrayOf(9))
            restart().app.outbox.ensureLoaded()
            assertFalse(SystemFileSystem.exists(stray))
        }

    @Test
    fun nothingIsKeptForNobody() =
        runTest {
            val nobody = TestApp()
            extra += nobody
            assertNull(nobody.app.outbox.addCost(request("eins"), newIdempotencyKey()))
            assertNull(nobody.app.outbox.addReceipt("a.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0005"))
            assertFalse(SystemFileSystem.exists(Path(nobody.offlineDirectory, "outbox", "outbox.json")))
        }

    @Test
    fun aSecondSendNowWhileOneRunsSendsNothingTwice() =
        runTest {
            cost("eins")
            cost("zwei")
            server.latencyMillis = 100
            accept()
            outbox.sendNow()
            outbox.sendNow()
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf("eins", "zwei"), titles())
        }

    @Test
    fun theTimerTriesAgainByItself() =
        runTest {
            outbox.autoRetry = true
            outbox.retryDelayMs = 10
            server.on("POST", "/api/v1/costs", "<html>Service Unavailable</html>", HttpStatusCode.ServiceUnavailable)
            val item = cost("eins")
            server.awaitUntil { posts().size >= 2 }
            accept()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertTrue(keys().all { it == item.key })
        }

    @Test
    fun afterASendTheCostsAreToldToReload() =
        runTest {
            cost("eins")
            val topics = mutableListOf<String>()
            val collector = launch(Dispatchers.Default) { app.changes.collect { topics += it } }
            server.awaitUntil { true }
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            server.awaitUntil { "costs" in topics }
            collector.cancel()
        }

    // --- reading, writing and what the answers mean ---

    @Test
    fun readingAFileSaysAbsentBytesOrFailed() =
        runTest {
            val folder = Path(server.offlineDirectory, "probe")
            SystemFileSystem.createDirectories(folder)
            assertEquals(FileRead.Absent, OfflineFiles.read(Path(folder, "none")))
            OfflineFiles.write(Path(folder, "some"), byteArrayOf(7))
            assertEquals(7, (OfflineFiles.read(Path(folder, "some")) as FileRead.Bytes).bytes.single().toInt())
            SystemFileSystem.createDirectories(Path(folder, "dir"))
            assertEquals(FileRead.Failed, OfflineFiles.read(Path(folder, "dir")))
            assertNull(OfflineFiles.bytes(Path(folder, "dir")))
        }

    @Test
    fun anIndexThatCannotBeReadLeavesEverythingAloneAndIsReadAtTheNextTry() =
        runTest {
            cost("eins")
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0008"))
            app.signedOut()
            runCurrent()
            val saved = Path(server.offlineDirectory, "saved-index.json")
            SystemFileSystem.atomicMove(indexFile, saved)
            SystemFileSystem.createDirectories(indexFile)
            val stray = Path(server.offlineDirectory, "outbox", "o-stray.bin")
            OfflineFiles.write(stray, byteArrayOf(9))

            server.signIn()
            assertNull(outbox.ensureLoaded())
            assertEquals(OutboxWarning.ReadFailed, outbox.state.value.warning)
            assertTrue(SystemFileSystem.exists(blobOf(id)))
            assertTrue(SystemFileSystem.exists(stray))
            assertNull(outbox.addCost(request("neu"), newIdempotencyKey()))

            SystemFileSystem.delete(indexFile)
            SystemFileSystem.atomicMove(saved, indexFile)
            assertEquals(app.offlineOwner(), outbox.ensureLoaded())
            assertEquals(2, outbox.state.value.items.size)
            assertNull(outbox.state.value.warning)
            assertTrue(SystemFileSystem.exists(blobOf(id)))
            assertFalse(SystemFileSystem.exists(stray))
        }

    @Test
    fun aSecondFileThatIsMovedAsideDoesNotReplaceTheFirstAndKeepsItsPictures() =
        runTest {
            val first = """{"version":99,"owner":"https://home.example.org|u1","items":[]}"""
            OfflineFiles.write(indexFile, first.encodeToByteArray())
            outbox.ensureLoaded()
            val picture = Path(server.offlineDirectory, "outbox", "o-photo.bin")
            OfflineFiles.write(picture, byteArrayOf(5))
            app.signedOut()
            runCurrent()
            val second = """{"version":98,"owner":"https://home.example.org|u1","items":[]}"""
            OfflineFiles.write(indexFile, second.encodeToByteArray())
            server.signIn()
            outbox.ensureLoaded()
            assertEquals(listOf(first, second).toSet(), asides().toSet())
            assertEquals(2, asides().size)
            assertTrue(SystemFileSystem.exists(picture))
        }

    @Test
    fun aFileFromBeforeTheNewFieldsStillReadsAndItsRefusalIsWordedInTheLanguageOfTheMoment() =
        runTest {
            val old =
                """{"version":1,"owner":"https://home.example.org|u1","items":[{"id":"o-1","kind":"cost","key":"old-key-0001",""" +
                    """"createdAt":"2026-11-12T10:00:00Z","status":"rejected",""" +
                    """"request":{"title":"alt","amountMinor":500,"category":"gifts"},""" +
                    """"rejection":{"code":"forbidden","message":"Keine Berechtigung","at":"2026-11-12T10:01:00Z"}}]}"""
            OfflineFiles.write(indexFile, old.encodeToByteArray())
            outbox.ensureLoaded()
            val item =
                outbox.state.value.items
                    .single()
            assertEquals(0, item.attempts)
            assertFalse(item.attempted)
            assertFalse(item.edited)
            val before = app.locale
            try {
                app.locale = "en"
                val english = rejectionTextOf(item)
                app.locale = "de"
                val german = rejectionTextOf(item)
                assertEquals(tr("m_error_forbidden"), german)
                assertNotEquals(english, german)
            } finally {
                app.locale = before
            }
        }

    @Test
    fun aReceiptWrittenBeforeThereWereFuelReceiptsStillLoadsAndGoesAsAPlainOne() =
        runTest {
            val old =
                """{"version":1,"owner":"https://home.example.org|u1","items":[{"id":"o-2","kind":"receipt","key":"old-key-0002",""" +
                    """"createdAt":"2026-11-12T10:00:00Z","receipt":{"fileName":"beleg.jpg","mime":"image/jpeg","file":"o-2.bin",""" +
                    """"size":3,"note":"Tankstelle","bookId":"b1","assetId":"a1"}}]}"""
            OfflineFiles.write(indexFile, old.encodeToByteArray())
            OfflineFiles.write(blobOf("o-2"), byteArrayOf(1, 2, 3))
            server.on("POST", "/api/v1/ai-tasks", """{"id":"t1"}""", HttpStatusCode.Created)
            outbox.ensureLoaded()
            val item =
                outbox.state.value.items
                    .single()
            assertNull(item.receipt?.fuel)
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            val fields = server.requestsTo("POST", "/api/v1/ai-tasks").single().formFields()
            assertEquals(setOf("note", "bookId", "assetId", "idempotencyKey", "file"), fields.keys)
            assertEquals("old-key-0002", fields["idempotencyKey"])
            assertEquals("a1", fields["assetId"])
        }

    @Test
    fun theOutboxHoldsNoMoreThanTwoHundredItems() =
        runTest {
            repeat(MAX_ITEMS) { assertNotNull(outbox.addCost(request("e$it"), newIdempotencyKey())) }
            assertNull(outbox.addCost(request("zu viel"), newIdempotencyKey()))
            assertEquals(Submitted.Full, outbox.submitCost(request("noch einer"), newIdempotencyKey()))
            assertEquals(MAX_ITEMS, outbox.state.value.items.size)
            assertTrue(posts().isEmpty())
        }

    @Test
    fun aChangeMadeBetweenTheChoiceAndTheSendIsSentNotTheOldRequest() =
        runTest {
            val first = cost("eins")
            cost("zwei")
            accept()
            var changed = false
            outbox.afterChoice = { id ->
                if (id == first.id && !changed) {
                    changed = true
                    assertEquals(Change.Done, outbox.replaceCost(id, request("eins, geaendert")))
                }
            }
            outbox.sendNow()
            afterPosts(2)
            assertEquals(listOf("eins, geaendert", "zwei"), titles())
        }

    @Test
    fun anItemThatGetsNoAnswerThreeTimesInARowGoesBehindTheOthers() =
        runTest {
            cost("kaputt")
            cost("gut")
            server.onBody("POST", "/api/v1/costs", "kaputt", "<html>Bad Gateway</html>", HttpStatusCode.BadGateway)
            accept()
            repeat(MISS_CAP) { n ->
                outbox.sendNow()
                afterPosts(n + 1)
            }
            assertEquals(List(MISS_CAP) { "kaputt" }, titles())
            assertEquals(
                MISS_CAP,
                outbox.state.value.items
                    .first()
                    .misses,
            )

            outbox.sendNow()
            afterPosts(MISS_CAP + 2)
            assertEquals(List(MISS_CAP) { "kaputt" } + listOf("gut", "kaputt"), titles())
            assertEquals(
                listOf("kaputt"),
                outbox.state.value.items.map {
                    it.request
                        ?.getValue("title")
                        ?.jsonPrimitive
                        ?.content
                },
            )
        }

    @Test
    fun answersWithoutTheServersEnvelopeThatDecideNothingKeepTheItemWaiting() =
        runTest {
            cost("eins")
            var sent = 0
            listOf(302, 407, 408, 511, 520, 530).forEach { status ->
                server.on("POST", "/api/v1/costs", "<html>$status</html>", HttpStatusCode(status, "x"))
                outbox.sendNow()
                afterPosts(++sent)
                val kept =
                    outbox.state.value.items
                        .single()
                assertEquals(STATUS_PENDING, kept.status, "status $status")
                assertNull(kept.rejection, "status $status")
                assertTrue(outbox.state.value.unreachable, "status $status")
            }
        }

    @Test
    fun otherAnswersWithoutTheEnvelopeAreRefusalsOfTheItem() =
        runTest {
            val item = cost("eins")
            server.on("POST", "/api/v1/costs", "<html>Request Entity Too Large</html>", HttpStatusCode.PayloadTooLarge)
            outbox.sendNow()
            afterPosts(1)
            assertEquals(
                STATUS_REJECTED,
                outbox.state.value.items
                    .single()
                    .status,
            )
            assertEquals(Change.Done, outbox.retry(item.id))
            server.on("POST", "/api/v1/costs", "<html>Blocked by the firewall</html>", HttpStatusCode.Forbidden)
            outbox.sendNow()
            afterPosts(2)
            val refused =
                outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, refused.status)
            assertEquals("forbidden", refused.rejection?.code)
        }

    @Test
    fun aServerErrorWithTheEnvelopeIsTriedThreeTimesThenRefusedAndDoesNotStopTheRun() =
        runTest {
            cost("kaputt")
            cost("gut")
            server.onBody(
                "POST",
                "/api/v1/costs",
                "kaputt",
                """{"error":{"code":"internal","message":"Boom","details":null}}""",
                HttpStatusCode.InternalServerError,
            )
            accept()
            outbox.sendNow()
            afterPosts(2)
            outbox.state.awaitValue { it.items.size == 1 }
            var kept =
                outbox.state.value.items
                    .single()
            assertEquals(1, kept.attempts)
            assertEquals(STATUS_PENDING, kept.status)
            assertFalse(outbox.state.value.unreachable)
            assertEquals(listOf("kaputt", "gut"), titles())

            outbox.sendNow()
            afterPosts(3)
            kept =
                outbox.state.value.items
                    .single()
            assertEquals(2, kept.attempts)
            assertEquals(STATUS_PENDING, kept.status)

            outbox.sendNow()
            afterPosts(4)
            kept =
                outbox.state.value.items
                    .single()
            assertEquals(MAX_ATTEMPTS, kept.attempts)
            assertEquals(STATUS_REJECTED, kept.status)
            assertEquals("internal", kept.rejection?.code)

            outbox.sendNow()
            server.awaitUntil { true }
            assertEquals(4, posts().size)
        }

    // --- the disk refusing writes ---

    private val partFile get() = Path(server.offlineDirectory, "outbox", "outbox.json.part")

    /** Every write of the index fails from now on: its temporary file is a folder that is not empty. */
    private fun breakWrites() {
        SystemFileSystem.createDirectories(Path(partFile, "keep"))
    }

    private fun repairWrites() {
        SystemFileSystem.delete(Path(partFile, "keep"), mustExist = false)
        SystemFileSystem.delete(partFile, mustExist = false)
    }

    @Test
    fun aFailedWriteOfTheIndexKeepsThePictureOfAReceiptThatWasSent() =
        runTest {
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1, 2), "", "", "", "receipt-key-0009"))
            breakWrites()
            server.on("POST", "/api/v1/ai-tasks", """{"id":"t1"}""", HttpStatusCode.Created)
            outbox.sendNow()
            server.awaitRequest("POST", "/api/v1/ai-tasks")
            outbox.state.awaitValue { it.items.isEmpty() && it.sendingId == null }
            assertTrue(SystemFileSystem.exists(blobOf(id)))

            repairWrites()
            val again = restart()
            again.app.outbox.ensureLoaded()
            assertEquals(
                listOf("receipt-key-0009"),
                again.app.outbox.state.value.items
                    .map { it.key },
            )
            again.on("POST", "/api/v1/ai-tasks", """{"id":"t1"}""", HttpStatusCode.OK)
            again.app.outbox.sendNow()
            again.awaitUntil { !SystemFileSystem.exists(blobOf(id)) }
            again.app.outbox.state
                .awaitValue { it.items.isEmpty() }
        }

    @Test
    fun changesThatCannotBeWrittenSayTheyFailedAndChangeNothing() =
        runTest {
            val item = cost("eins")
            server.onBody(
                "POST",
                "/api/v1/costs",
                "eins",
                """{"error":{"code":"forbidden","message":"No","details":null}}""",
                HttpStatusCode.Forbidden,
            )
            outbox.sendNow()
            outbox.state.awaitValue { it.items.firstOrNull()?.status == STATUS_REJECTED && it.sendingId == null }
            val receipt = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0010"))

            breakWrites()
            assertEquals(Change.WriteFailed, outbox.retry(item.id))
            assertEquals(Change.WriteFailed, outbox.replaceCost(item.id, request("eins, besser")))
            assertEquals(Change.WriteFailed, outbox.discard(receipt))
            assertEquals(Change.Gone, outbox.discard("o-unknown"))
            assertEquals(
                STATUS_REJECTED,
                outbox.state.value.items
                    .first { it.id == item.id }
                    .status,
            )
            assertEquals(
                "eins",
                outbox.state.value.items
                    .first { it.id == item.id }
                    .request
                    ?.getValue("title")
                    ?.jsonPrimitive
                    ?.content,
            )
            assertEquals(2, outbox.state.value.items.size)
            assertTrue(SystemFileSystem.exists(blobOf(receipt)))

            repairWrites()
            assertEquals(Change.Done, outbox.discard(receipt))
            assertFalse(SystemFileSystem.exists(blobOf(receipt)))
        }

    @Test
    fun nothingIsKeptWhenTheIndexCannotBeWritten() =
        runTest {
            outbox.ensureLoaded()
            breakWrites()
            assertNull(outbox.addCost(request("eins"), newIdempotencyKey()))
            assertEquals(Submitted.NotKept, outbox.submitCost(request("zwei"), newIdempotencyKey()))
            assertEquals(Submitted.NotKept, outbox.submitReceipt("a.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0011"))
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertTrue(posts().isEmpty())
            assertEquals(
                emptyList(),
                OfflineFiles
                    .list(Path(server.offlineDirectory, "outbox"))
                    .filter { it.name.endsWith(".bin") },
            )
        }

    // --- an item that was changed after an attempt ---

    private suspend fun attemptedButNeverAnswered(
        title: String,
        key: String,
        notes: String? = null,
        first: CostsCreateRequest = request(title, notes = notes),
    ): OutboxItem {
        server.dropAnswers = true
        val result = outbox.submitCost(first, key)
        server.dropAnswers = false
        assertEquals(Submitted.Queued, result)
        val item =
            outbox.state.value.items
                .single()
        assertTrue(item.attempted)
        assertEquals(key, keys().single())
        assertEquals(key, item.key)
        return item
    }

    @Test
    fun aChangeOfOnlyIgnoredFieldsIsAppliedToTheEntryTheFirstAttemptBooked() =
        runTest {
            val item = attemptedButNeverAnswered("eins", "edit-key-0001", notes = "alt")
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins", notes = "neu", payee = "Velo AG")))
            assertTrue(
                outbox.state.value.items
                    .single()
                    .edited,
            )

            // the server has the first version already, so the repeat is answered with 200
            server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.OK)
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf("edit-key-0001", "edit-key-0001"), keys())
            val patch = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals("neu", patch.getValue("notes").jsonPrimitive.content)
            assertEquals("Velo AG", patch.getValue("payee").jsonPrimitive.content)
            assertEquals(0, patch.getValue("tagIds").jsonArray.size)
            assertEquals(JsonNull, patch.getValue("assetId"))
            assertNull(patch["title"])
            assertNull(patch["amountMinor"])
        }

    private fun threeShares(vararg ids: String) =
        ids.joinToString(",", "[", "]") { """{"userId":"$it","userName":"$it","shareBps":3333,"amountMinor":167}""" }

    private fun threePeopleBook() {
        server.household()
        server.on(
            "GET",
            "/api/v1/cost-books",
            page(
                costBook(
                    "b1",
                    "Haushalt",
                    participants = participants(participant("u1", "Anna"), participant("u2", "Ben"), participant("u3", "Cleo")),
                ),
            ),
        )
    }

    private suspend fun sentAfterEdit(
        first: CostsCreateRequest,
        second: CostsCreateRequest,
        saved: String,
        key: String,
    ): OutboxItem {
        val item = attemptedButNeverAnswered("eins", key, first = first)
        assertEquals(Change.Done, outbox.replaceCost(item.id, second))
        server.on("POST", "/api/v1/costs", saved, HttpStatusCode.OK)
        server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
        outbox.sendNow()
        outbox.state.awaitValue { it.items.isEmpty() || it.items.singleOrNull()?.status == STATUS_REJECTED }
        return item
    }

    private fun patchSent() = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json

    @Test
    fun aConversionTakenAwayAfterAnAttemptIsClearedOnTheEntryTheAttemptBooked() =
        runTest {
            server.household()
            val booked =
                costEntry(
                    "c1",
                    amountMinor = 500,
                    currency = "EUR",
                    exchangeRate = "0.95",
                    convertedAmountMinor = 475,
                    convertedCurrency = "CHF",
                )
            sentAfterEdit(
                request("eins").copy(currency = "EUR", exchangeRate = "0.95"),
                request("eins", notes = "neu").copy(currency = "EUR"),
                booked,
                "edit-key-0010",
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            val patch = patchSent()
            assertEquals(JsonNull, patch.getValue("exchangeRate"))
            assertEquals("neu", patch.getValue("notes").jsonPrimitive.content)
            assertNull(patch["paidByUserId"])
            assertNull(patch["splitMode"])
        }

    @Test
    fun severalPayersTakenBackToNobodyAfterAnAttemptAreClearedOnTheEntry() =
        runTest {
            val booked = costEntry("c1", amountMinor = 500, payers = "[${entryParty("u1", "Anna", 300)},${entryParty("u2", "Ben", 200)}]")
            val several =
                listOf(
                    CostsCreateRequestShareAmountsItem(userId = "u1", amountMinor = 300),
                    CostsCreateRequestShareAmountsItem(userId = "u2", amountMinor = 200),
                )
            sentAfterEdit(
                request("eins").copy(paidByUserId = null, payers = several),
                request("eins", notes = "neu").copy(paidByUserId = null),
                booked,
                "edit-key-0011",
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(JsonNull, patchSent().getValue("paidByUserId"))
            assertTrue(server.requestsTo("GET", "/api/v1/household").isEmpty())
        }

    @Test
    fun narrowedPeopleTakenBackToEverybodyAfterAnAttemptAreEverybodyOnTheEntry() =
        runTest {
            threePeopleBook()
            sentAfterEdit(
                request("eins"),
                request("eins", notes = "neu").copy(participantIds = null),
                costEntry("c1", amountMinor = 500, shares = threeShares("u1", "u2")),
                "edit-key-0012",
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            val patch = patchSent()
            assertEquals("equal", patch.getValue("splitMode").jsonPrimitive.content)
            assertNull(patch["participantIds"])
            assertNull(patch["exchangeRate"])
        }

    @Test
    fun anEntryEverybodyAlreadyBearsGetsNoSplitChangeFromAnEditThatNamesNobody() =
        runTest {
            threePeopleBook()
            sentAfterEdit(
                request("eins"),
                request("eins", notes = "neu").copy(participantIds = null),
                costEntry("c1", amountMinor = 500, shares = threeShares("u1", "u2", "u3")),
                "edit-key-0013",
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertNull(patchSent()["splitMode"])
        }

    @Test
    fun aChangeOfOnlyNotesSendsTheSmallPatchAndAsksForNothingElse() =
        runTest {
            sentAfterEdit(
                request("eins", notes = "alt"),
                request("eins", notes = "neu"),
                costEntry("c1", amountMinor = 500),
                "edit-key-0014",
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(setOf("notes", "payee", "assetId", "tagIds"), patchSent().keys - setOf("countsAsExpense", "deductible"))
            assertTrue(server.requestsTo("GET", "/api/v1/household").isEmpty())
            assertTrue(server.requestsTo("GET", "/api/v1/cost-books").isEmpty())
        }

    @Test
    fun aDifferenceThatCannotBeSaidSafelyKeepsTheItemRefusedAndSendsNoPatch() =
        runTest {
            threePeopleBook()
            sentAfterEdit(
                request("eins"),
                request("eins", notes = "neu").copy(participantIds = null),
                costEntry("c1", amountMinor = 500, shares = threeShares("u1", "u9")),
                "edit-key-0015",
            )
            val refused =
                outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, refused.status)
            assertEquals(tr("m_outbox_edited_key_reused"), rejectionTextOf(refused))
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
        }

    @Test
    fun anAnswerThatCannotBeReadIsNotTakenForTheEntryTheItemWanted() =
        runTest {
            sentAfterEdit(request("eins"), request("eins", notes = "neu"), """{"id":"c1"}""", "edit-key-0016")
            val refused =
                outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, refused.status)
            assertEquals(tr("m_outbox_edited_key_reused"), rejectionTextOf(refused))
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
        }

    @Test
    fun peopleThatCannotBeReadAreNotGuessedAndTheItemCanBeSentAgainLater() =
        runTest {
            val item =
                sentAfterEdit(
                    request("eins"),
                    request("eins", notes = "neu").copy(participantIds = null),
                    costEntry("c1", amountMinor = 500, shares = threeShares("u1", "u2")),
                    "edit-key-0017",
                )
            val refused =
                outbox.state.value.items
                    .single()
            assertEquals(EDIT_NOT_APPLIED, refused.rejection?.code)
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())

            threePeopleBook()
            assertEquals(Change.Done, outbox.retry(item.id))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals("equal", patchSent().getValue("splitMode").jsonPrimitive.content)
        }

    @Test
    fun aChangeIsNotPatchedWhenTheServerBooksTheEditedEntryNew() =
        runTest {
            val item = attemptedButNeverAnswered("eins", "edit-key-0002", notes = "alt")
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins", notes = "neu")))
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(
                "neu",
                posts()
                    .last()
                    .json
                    .getValue("notes")
                    .jsonPrimitive.content,
            )
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
        }

    @Test
    fun aChangeOfAnItemNobodyTriedIsNotAnEditToApply() =
        runTest {
            val item = cost("eins")
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins", notes = "neu")))
            assertFalse(
                outbox.state.value.items
                    .single()
                    .edited,
            )
            server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.OK)
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
        }

    @Test
    fun aChangeThatCannotBeAppliedKeepsTheItemRefusedWithAClearMessageAndSendsItAgain() =
        runTest {
            val item = attemptedButNeverAnswered("eins", "edit-key-0003", notes = "alt")
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins", notes = "neu")))
            server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.OK)
            server.onError("PATCH", "/api/v1/costs/c1", HttpStatusCode.BadRequest, "invalid_request")
            outbox.sendNow()
            outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED }
            val refused =
                outbox.state.value.items
                    .single()
            assertEquals(EDIT_NOT_APPLIED, refused.rejection?.code)
            assertEquals(tr("m_outbox_edit_not_applied"), rejectionTextOf(refused))

            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            assertEquals(Change.Done, outbox.retry(item.id))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(2, server.requestsTo("PATCH", "/api/v1/costs/c1").size)
        }

    @Test
    fun aKeyUsedForADifferentEditedEntrySaysAnEarlierVersionMayBeBooked() =
        runTest {
            val item = attemptedButNeverAnswered("eins", "edit-key-0004")
            assertEquals(Change.Done, outbox.replaceCost(item.id, request("eins, ganz anders")))
            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.Conflict,
                "conflict",
                details = """{"code":"idempotency_key_reused"}""",
            )
            outbox.sendNow()
            outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED }
            val refused =
                outbox.state.value.items
                    .single()
            assertEquals(tr("m_outbox_edited_key_reused"), rejectionTextOf(refused))

            val plain = cost("zwei")
            server.onBody(
                "POST",
                "/api/v1/costs",
                "zwei",
                """{"error":{"code":"conflict","message":"Conflict","details":{"code":"idempotency_key_reused"}}}""",
                HttpStatusCode.Conflict,
            )
            outbox.sendNow()
            outbox.state.awaitValue { it.items.first { i -> i.id == plain.id }.status == STATUS_REJECTED }
            assertEquals(
                tr("quick_error_key_used"),
                rejectionTextOf(
                    outbox.state.value.items
                        .first { it.id == plain.id },
                ),
            )
        }
}
