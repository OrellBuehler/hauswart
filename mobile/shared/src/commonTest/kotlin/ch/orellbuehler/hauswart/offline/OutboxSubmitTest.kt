package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class OutboxSubmitTest {
    private val extra = mutableListOf<TestApp>()
    private val server = TestApp().also { it.signIn() }
    private val outbox = server.app.outbox

    @AfterTest
    fun tearDown() {
        extra.forEach { it.close() }
        server.close()
    }

    private fun request(title: String) =
        CostsCreateRequest(
            bookId = "b1",
            date = "2026-11-12",
            title = title,
            amountMinor = 500,
            currency = "CHF",
            category = "gifts",
            paidByUserId = "u1",
            splitMode = "equal",
            participantIds = listOf("u1", "u2"),
        )

    private fun keys() =
        server.requestsTo("POST", "/api/v1/costs").map {
            it.json
                .getValue("idempotencyKey")
                .jsonPrimitive.content
        }

    @Test
    fun theEntryIsOnTheDeviceBeforeTheServerAnswersAndGoneOnceItDid() =
        runTest {
            server.latencyMillis = 400
            server.on("POST", "/api/v1/costs", costEntry("c7"), HttpStatusCode.Created)
            val result = async(Dispatchers.Default) { outbox.submitCost(request("eins"), "write-ahead-0001") }
            server.awaitRequest("POST", "/api/v1/costs")
            val waiting =
                outbox.state.value.items
                    .single()
            assertEquals("write-ahead-0001", waiting.key)
            assertEquals(waiting.id, outbox.state.value.sendingId)

            val sent = assertIs<Submitted.Sent>(result.await())
            assertEquals("c7", sent.id)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(listOf("write-ahead-0001"), keys())
        }

    @Test
    fun theKeyOfAnAttemptThatLostItsAnswerIsTheKeyOfTheQueuedItem() =
        runTest {
            server.dropAnswers = true
            val result = outbox.submitCost(request("eins"), "write-ahead-0002")
            assertEquals(Submitted.Queued, result)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("write-ahead-0002", item.key)
            assertEquals(keys().single(), item.key)
            assertTrue(item.attempted)
            assertTrue(outbox.state.value.unreachable)

            server.dropAnswers = false
            server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.OK)
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(listOf("write-ahead-0002", "write-ahead-0002"), keys())
        }

    @Test
    fun aClientTimeoutIsNoAnswerAndQueuesTheEntry() =
        runTest {
            val slow = TestApp(clientTimeoutMillis = 100).also { it.signIn() }
            extra += slow
            slow.latencyMillis = 1500
            val result = slow.app.outbox.submitCost(request("eins"), "write-ahead-0003")
            assertEquals(Submitted.Queued, result)
            assertEquals(
                "write-ahead-0003",
                slow.app.outbox.state.value.items
                    .single()
                    .key,
            )
        }

    @Test
    fun theServersRefusalIsHandedBackAndTheItemStaysUntilItIsDiscarded() =
        runTest {
            server.onError("POST", "/api/v1/costs", HttpStatusCode.BadRequest, "invalid_request", "Titel fehlt")
            val result = assertIs<Submitted.Refused>(outbox.submitCost(request("eins"), "write-ahead-0004"))
            assertEquals("invalid_request", result.error.code)
            val item = assertNotNull(outbox.itemOf(result.itemId))
            assertEquals(STATUS_REJECTED, item.status)

            assertEquals(Change.Done, outbox.discard(result.itemId))
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
        }

    @Test
    fun aServerErrorOfItsOwnIsHandedBackAndNoRunSendsTheItemAgainBeforeItIsDiscarded() =
        runTest {
            server.onError("POST", "/api/v1/costs", HttpStatusCode.InternalServerError, "internal")
            val result = assertIs<Submitted.Refused>(outbox.submitCost(request("eins"), "write-ahead-0005"))
            // refused at once, not pending: a run that goes on meanwhile must not send it again before the form discards it
            val item = assertNotNull(outbox.itemOf(result.itemId))
            assertEquals(STATUS_REJECTED, item.status)
            assertEquals(1, item.attempts)
            assertEquals(0, outbox.sendAndCount())
            assertEquals(1, server.requestsTo("POST", "/api/v1/costs").size)
        }

    @Test
    fun withoutAFolderNothingIsKeptAndTheCallerSendsItself() =
        runTest {
            val bare = TestApp(keepOffline = false).also { it.signIn() }
            extra += bare
            assertEquals(Submitted.NotKept, bare.app.outbox.submitCost(request("eins"), newIdempotencyKey()))
            assertEquals(
                Submitted.NotKept,
                bare.app.outbox.submitReceipt("a.jpg", "image/jpeg", byteArrayOf(1), "", "", "", "write-ahead-0006"),
            )
            assertTrue(bare.requests.isEmpty())
        }

    @Test
    fun aReceiptIsOnTheDeviceBeforeItIsSentAndItsPictureIsGoneAfterwards() =
        runTest {
            server.latencyMillis = 400
            server.on("POST", "/api/v1/ai-tasks", """{"id":"t3"}""", HttpStatusCode.Created)
            val result =
                async(Dispatchers.Default) {
                    outbox.submitReceipt("beleg.jpg", "image/jpeg", byteArrayOf(1, 2, 3), "Tanken", "b1", "", "write-ahead-0007")
                }
            server.awaitRequest("POST", "/api/v1/ai-tasks")
            val waiting =
                outbox.state.value.items
                    .single()
            val blob = Path(server.offlineDirectory, "outbox", waiting.receipt!!.file)
            assertTrue(SystemFileSystem.exists(blob))

            assertEquals("t3", assertIs<Submitted.Sent>(result.await()).id)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            server.awaitUntil { !SystemFileSystem.exists(blob) }
        }
}
