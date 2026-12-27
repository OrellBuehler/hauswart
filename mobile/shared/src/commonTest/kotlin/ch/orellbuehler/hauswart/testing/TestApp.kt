package ch.orellbuehler.hauswart.testing

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.platform.DeviceInfo
import ch.orellbuehler.hauswart.platform.MemoryStore
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.plugins.HttpTimeout
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.io.IOException
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.files.SystemTemporaryDirectory
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.concurrent.Volatile
import kotlin.random.Random
import kotlin.time.Duration.Companion.seconds

class Recorded(
    val method: String,
    val path: String,
    val query: String,
    val body: String,
    /** The request headers, names in lower case. */
    val headers: Map<String, String> = emptyMap(),
) {
    /** The request body as JSON. */
    val json: JsonObject get() = Json.parseToJsonElement(body).jsonObject
}

private const val MAIN_ATTEMPTS = 50

/**
 * A [HauswartApp] on a mock server for store tests. Answer requests with [on]; every request is
 * kept in [requests]. Call [close] after the test (an `@AfterTest`), which restores the main
 * dispatcher the stores run on.
 *
 * The stores and the app's background work run on the test's own thread, one at a time, as they do on the main thread of a phone.
 * What a call launches therefore starts when the test waits ([await]) or calls `runCurrent()`, not before the call returns.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TestApp(
    val settings: MemoryStore = MemoryStore(),
    val secure: MemoryStore = MemoryStore(),
    /** The folder the app keeps the outbox and the offline cache in; removed by [close]. A second app on the same one is a restart. */
    val offlineDirectory: Path = Path(SystemTemporaryDirectory, "hauswart-offline-${Random.nextLong().toULong()}"),
    /** False: the app has no folder for offline use at all, so nothing can be queued. */
    keepOffline: Boolean = true,
    /** Installs the client's request timeout, for tests about a request that gets no answer in time (with [latencyMillis]). */
    clientTimeoutMillis: Long? = null,
    /** `android` or `ios`, for what only one of the apps has. */
    platform: String = "android",
) {
    // The mock engine answers on another thread (one at a time), so both collections are replaced
    // as a whole instead of mutated: a test may read them at any moment.
    @Volatile
    private var recorded = emptyList<Recorded>()
    val requests: List<Recorded> get() = recorded

    /** While true the mock server cannot be reached at all. */
    @Volatile
    var offline = false

    /** How long the mock server takes to answer, for tests about what happens while a request is in flight. */
    @Volatile
    var latencyMillis = 0L

    /** While true the mock server receives and records each request, then the connection breaks before the answer arrives. */
    @Volatile
    var dropAnswers = false

    @Volatile
    private var replies = emptyMap<String, Pair<HttpStatusCode, String>>()

    private class BodyReply(
        val method: String,
        val path: String,
        val part: String,
        val reply: Pair<HttpStatusCode, String>,
    )

    @Volatile
    private var bodyReplies = emptyList<BodyReply>()

    private class QueryReply(
        val method: String,
        val path: String,
        val part: String,
        val reply: Pair<HttpStatusCode, String>,
    )

    @Volatile
    private var queryReplies = emptyList<QueryReply>()

    init {
        installMain()
    }

    /**
     * A request of the test before may be resuming on the main dispatcher at this very moment ([close] says why it stays). The test
     * library answers that with an exception, here or at the next call, although nothing is wrong: the resumption takes no time, so
     * the dispatcher is set again. What fails every time is thrown.
     */
    private fun installMain() {
        repeat(MAIN_ATTEMPTS - 1) {
            try {
                return Dispatchers.setMain(StandardTestDispatcher())
            } catch (e: IllegalStateException) {
                println("the main dispatcher was in use, set again: ${e.message}")
            }
        }
        Dispatchers.setMain(StandardTestDispatcher())
    }

    /** The folder the app keeps car models in: one per test app, removed by [close]. */
    val modelDirectory: Path = Path(SystemTemporaryDirectory, "hauswart-models-${Random.nextLong().toULong()}")

    /** The mock server's client, for a second app that talks to the same server (the one of the share sheet). */
    val client: HttpClient =
        HttpClient(
            MockEngine.create {
                dispatcher = Dispatchers.Default.limitedParallelism(1)
                addHandler { request ->
                    check(!offline) { "connection refused" }
                    val path = request.url.encodedPath
                    val query = request.url.encodedQuery
                    val text = request.body.toByteArray().decodeToString()
                    val sent = request.headers.entries().associate { it.key.lowercase() to it.value.first() }
                    recorded = recorded + Recorded(request.method.value, path, query, text, sent)
                    // the server decides when the request arrives; the latency is the way back
                    val (status, body) =
                        bodyReplies.lastOrNull { it.method == request.method.value && it.path == path && it.part in text }?.reply
                            ?: queryReplies
                                .lastOrNull {
                                    it.method == request.method.value && it.path == path && it.part in query
                                }?.reply
                            ?: replies["${request.method.value} $path"]
                            ?: (HttpStatusCode.NotFound to """{"error":{"code":"not_found","message":"Not found"}}""")
                    if (latencyMillis > 0) delay(latencyMillis)
                    check(!dropAnswers) { "connection reset" }
                    respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
                }
            },
        ) {
            if (clientTimeoutMillis != null) install(HttpTimeout) { requestTimeoutMillis = clientTimeoutMillis }
        }

    val app: HauswartApp =
        HauswartApp(
            secure = secure,
            settings = settings,
            device = DeviceInfo(name = "Test phone", platform = platform, language = "de"),
            client = client,
            modelDirectory = modelDirectory.toString(),
            offlineDirectory = if (keepOffline) offlineDirectory.toString() else null,
        ).also {
            it.outbox.autoRetry = false
            it.outbox.sendOnSignIn = false
            it.replica.automatic = false
        }

    /** Answers `METHOD path` (without the query) with [body] and [status]. */
    fun on(
        method: String,
        path: String,
        body: String,
        status: HttpStatusCode = HttpStatusCode.OK,
    ) {
        replies = replies + ("$method $path" to (status to body))
    }

    /** Like [on], but only for a request whose query string contains [queryPart] (`parentAssetId=c1`); it wins over [on]. */
    fun onQuery(
        method: String,
        path: String,
        queryPart: String,
        body: String,
        status: HttpStatusCode = HttpStatusCode.OK,
    ) {
        queryReplies = queryReplies + QueryReply(method, path, queryPart, status to body)
    }

    /** Like [on], but only for a request whose body contains [bodyPart]; it wins over [onQuery] and [on]. */
    fun onBody(
        method: String,
        path: String,
        bodyPart: String,
        body: String,
        status: HttpStatusCode = HttpStatusCode.OK,
    ) {
        bodyReplies = bodyReplies + BodyReply(method, path, bodyPart, status to body)
    }

    fun onError(
        method: String,
        path: String,
        status: HttpStatusCode,
        code: String,
        message: String = code,
        details: String = "null",
    ) = on(method, path, """{"error":{"code":"$code","message":"$message","details":$details}}""", status)

    /** A signed-in user on a server, as after the sign-in screen. */
    fun signIn(
        serverUrl: String = "https://home.example.org",
        user: User = User(id = "u1", username = "anna", displayName = "Anna", role = "admin", locale = "de"),
    ) {
        app.session.setServer(serverUrl)
        app.session.signIn("hw_test", user)
    }

    /** Answers the household and its people, which most screens load first. */
    fun household(
        name: String = "Example Home",
        features: List<String>? = null,
    ) {
        val list = features?.joinToString(",", prefix = ",\"features\":[", postfix = "]") { "\"$it\"" }.orEmpty()
        on(
            "GET",
            "/api/v1/household",
            """{"name":"$name","timezone":"Europe/Zurich","currency":"CHF","handoverDate":null,
                "settings":{"dueSoonDays":7,"digestTime":"07:00","defectDeadlineMonths":24},"updatedAt":"2026-01-01T00:00:00.000Z"$list}""",
        )
        on("GET", "/api/v1/users/directory", """{"items":[{"id":"u1","displayName":"Anna","ownershipBps":10000}],"nextCursor":null}""")
    }

    fun requestsTo(
        method: String,
        path: String,
    ): List<Recorded> = requests.filter { it.method == method && it.path == path }

    /**
     * Waits until the mock server received `METHOD path` (the work that sends it may run in another scope); with
     * [matching] the first such request that satisfies it (a query parameter, say).
     */
    suspend fun awaitRequest(
        method: String,
        path: String,
        matching: (Recorded) -> Boolean = { true },
    ): Recorded =
        withContext(Dispatchers.Default) {
            withTimeout(40.seconds) {
                var found = requestsTo(method, path).firstOrNull(matching)
                while (found == null) {
                    delay(10)
                    found = requestsTo(method, path).firstOrNull(matching)
                }
                found
            }
        }

    /** Waits until [predicate] holds, for a condition outside the states (a file that is gone, say). */
    suspend fun awaitUntil(predicate: () -> Boolean) {
        withContext(Dispatchers.Default) {
            withTimeout(40.seconds) {
                while (!predicate()) delay(10)
            }
        }
    }

    /**
     * Stops the app's background work. The main dispatcher stays a test dispatcher on purpose: a
     * request that is still in flight when a test ends resumes on it, and with no main dispatcher
     * that resumption fails and is reported against whichever test runs next.
     */
    fun close() {
        app.background.cancel()
        removeTree(modelDirectory)
        removeTree(offlineDirectory)
    }

    /** The app may still write or delete here on another thread (it clears its files after a sign-out); what is left stays in the temporary folder. */
    private fun removeTree(path: Path) {
        try {
            if (!SystemFileSystem.exists(path)) return
            if (SystemFileSystem.metadataOrNull(path)?.isDirectory == true) SystemFileSystem.list(path).forEach { removeTree(it) }
            SystemFileSystem.delete(path, mustExist = false)
        } catch (e: IOException) {
            println("test files left in $path: ${e.message}")
        }
    }
}

/**
 * Waits until the store's state satisfies [predicate]. The mock engine answers on another thread,
 * so a test waits for the outcome instead of assuming it is there.
 */
suspend fun <S : Any> Store<S>.await(predicate: (S) -> Boolean): S = state.awaitValue(predicate)

/** Waits until a state flow (the session, say) holds a value that satisfies [predicate]. */
suspend fun <T> StateFlow<T>.awaitValue(predicate: (T) -> Boolean): T =
    withContext(Dispatchers.Default) {
        withTimeout(40.seconds) { first(predicate) }
    }
