package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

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
            server.onError("POST", "/api/v1/costs", HttpStatusCode.ServiceUnavailable, "internal")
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
            outbox.state.awaitValue { it.unreachable && it.sendingId == null }
            assertEquals(1, outbox.state.value.items.size)
            server.offline = false
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(1, posts().size)
        }

    @Test
    fun aTimeoutOfTheClientIsNoAnswerEither() =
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
            assertFalse(outbox.retry("o-unknown"))

            accept()
            assertTrue(outbox.retry(item.id))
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
            assertTrue(outbox.replaceCost(item.id, request("eins, besser")))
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

            assertTrue(outbox.replaceCost(item.id, request("eins, nochmal")))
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
            assertTrue(outbox.replaceCost(item.id, request("eins, besser")))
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
            assertTrue(outbox.replaceCost(item.id, request("eins, ohne bank")))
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
            assertFalse(outbox.discard(item.id))
            assertFalse(outbox.replaceCost(item.id, request("zu spaet")))
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf("eins"), titles())
        }

    @Test
    fun aDiscardedItemIsNeverSent() =
        runTest {
            val item = cost("eins")
            cost("zwei")
            assertTrue(outbox.discard(item.id))
            assertFalse(outbox.discard(item.id))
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
            val text = assertNotNull(OfflineFiles.read(indexFile)).decodeToString()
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
        }

    @Test
    fun signingOutWipesTheItemsAndTheFiles() =
        runTest {
            cost("eins")
            val id = assertNotNull(outbox.addReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "receipt-key-0004"))
            val blob = Path(server.offlineDirectory, "outbox", "$id.bin")
            assertTrue(SystemFileSystem.exists(indexFile))
            assertTrue(SystemFileSystem.exists(blob))

            app.signedOut()
            outbox.state.awaitValue { it.items.isEmpty() }
            server.awaitUntil { !SystemFileSystem.exists(indexFile) && !SystemFileSystem.exists(blob) }
            assertNull(outbox.addCost(request("nach dem Abmelden"), newIdempotencyKey()))
        }

    @Test
    fun aSendThatIsOnItsWayWhenThePersonSignsOutLeavesNothingBehind() =
        runTest {
            cost("eins")
            server.latencyMillis = 300
            accept()
            outbox.sendNow()
            outbox.state.awaitValue { it.sendingId != null }
            app.signedOut()
            outbox.state.awaitValue { it.items.isEmpty() && it.sendingId == null }
            server.awaitUntil { !SystemFileSystem.exists(indexFile) }
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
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
            val aside = Path(server.offlineDirectory, "outbox", "outbox.unreadable.json")
            assertEquals(old, OfflineFiles.read(aside)?.decodeToString())
            assertFalse(SystemFileSystem.exists(indexFile))

            cost("neu")
            assertEquals(old, OfflineFiles.read(aside)?.decodeToString())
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
            assertEquals(
                "{not json",
                OfflineFiles.read(Path(server.offlineDirectory, "outbox", "outbox.unreadable.json"))?.decodeToString(),
            )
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
            server.onError("POST", "/api/v1/costs", HttpStatusCode.ServiceUnavailable, "internal")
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
}
