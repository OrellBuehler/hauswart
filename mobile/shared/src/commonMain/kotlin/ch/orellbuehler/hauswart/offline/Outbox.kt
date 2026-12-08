package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.uiErrorOf
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.receipts.postReceipt
import ch.orellbuehler.hauswart.feature.receipts.receiptErrorText
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.io.files.Path
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.concurrent.Volatile
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/** The version of the file `outbox.json`. Another version is moved aside and read as an empty outbox, never overwritten. */
internal const val OUTBOX_VERSION = 1

internal const val KIND_COST = "cost"
internal const val KIND_RECEIPT = "receipt"
internal const val STATUS_PENDING = "pending"
internal const val STATUS_REJECTED = "rejected"

@Serializable
internal data class OutboxFile(
    val version: Int,
    /** Whose items these are: server and user, see [HauswartApp.offlineOwner]. */
    val owner: String,
    val items: List<OutboxItem>,
)

/**
 * One thing that waits to be sent. [key] is its idempotency key from the moment it was made, for as long as it exists: a send
 * that is repeated never books twice. A cost holds [request], the body of `POST /costs` as the generated client sends it
 * (without the key, which is added when sending), so a field the forms gain later is carried without a change of this class.
 * A receipt holds [receipt] and its picture in the file [ReceiptPayload.file] next to the index.
 */
@Serializable
internal data class OutboxItem(
    val id: String,
    val kind: String,
    val key: String,
    /** UTC ISO string. */
    val createdAt: String,
    val status: String = STATUS_PENDING,
    val request: JsonObject? = null,
    val receipt: ReceiptPayload? = null,
    val rejection: Rejection? = null,
)

@Serializable
internal data class ReceiptPayload(
    val fileName: String,
    val mime: String,
    /** The name of the file with the bytes, in the outbox folder. */
    val file: String,
    val size: Long,
    val note: String = "",
    val bookId: String = "",
    val assetId: String = "",
)

/** Why the server refused an item: what it said, as text to show, and its codes. */
@Serializable
internal data class Rejection(
    val code: String,
    val detailCode: String? = null,
    val message: String,
    val at: String,
)

internal data class OutboxState(
    val items: List<OutboxItem> = emptyList(),
    /** The item that is on its way; it cannot be changed meanwhile. */
    val sendingId: String? = null,
    /** The last attempt got no answer from the server. */
    val unreachable: Boolean = false,
)

/**
 * What was entered without the server: new cost entries and receipts, kept on the device until the server takes them.
 *
 * **Storage.** `<directory>/outbox/outbox.json` (version, owner, items in the order they were entered) and one
 * `<item>.bin` per receipt, all written next to themselves and moved into place. The owner is server and user: an outbox
 * of another one is wiped, never sent, and so is everything when the person signs out ([clear]). With no directory
 * nothing can be stored ([addCost] and [addReceipt] say so by returning null) and the screens show the failure as before.
 *
 * **Sending** ([sendNow]) takes the items in order, one at a time, in the app's background scope. A send the server took (2xx,
 * also the answer to an idempotent repeat) removes the item. No answer from the server ([ApiException.isUnreachable], a
 * non-JSON answer such as a login page of a hotel network, a 429, a 401) keeps the item and stops: it tries again when
 * the app comes forward, when the platform reports a connection, on a pull to refresh, on "send now" and, while the app
 * lives, after 30 seconds, then a minute and so on. Any other answer is the server's decision: the item is kept as rejected,
 * with the message, until the person changes it ([replaceCost]), sends it again ([retry]) or discards it ([discard]); it does
 * not hold up the items after it.
 */
class Outbox internal constructor(
    private val app: HauswartApp,
    directory: String?,
) {
    private val folder: Path? = directory?.let { Path(it, FOLDER) }
    private val index: Path? = folder?.let { Path(it, INDEX) }
    private val lock = Mutex()
    private val sender = Mutex()
    private val json = Json { ignoreUnknownKeys = true }
    private val mutableState = MutableStateFlow(OutboxState())
    internal val state: StateFlow<OutboxState> = mutableState.asStateFlow()

    @Volatile
    private var loadedFor: String? = null

    @Volatile
    private var generation = 0

    @Volatile
    private var retryJob: Job? = null

    @Volatile
    private var retries = 0

    /** How long the first wait between two attempts is; each further wait doubles, up to five minutes. */
    internal var retryDelayMs: Long = FIRST_RETRY_MS

    /** Tests switch the timer off: their clock is virtual and would run every wait at once. */
    internal var autoRetry: Boolean = true

    /** Reads the outbox from the device if that has not happened for the person who is signed in; null when there is nobody or no folder. */
    internal suspend fun ensureLoaded(): String? {
        val owner = app.offlineOwner()
        if (owner == null || folder == null) return null
        if (loadedFor == owner) return owner
        lock.withLock {
            if (loadedFor != owner) {
                val items = withContext(Dispatchers.IO) { readFromDisk(owner) }
                loadedFor = owner
                mutableState.value = OutboxState(items = items)
            }
        }
        return owner
    }

    /** Keeps a new cost entry for sending; null when it could not be kept (no folder, nobody signed in, the disk). */
    internal suspend fun addCost(
        request: CostsCreateRequest,
        key: String,
    ): String? {
        val body = ApiHttp.JSON.encodeToJsonElement(CostsCreateRequest.serializer(), request.copy(idempotencyKey = null)) as? JsonObject
        return add(OutboxItem(newId(), KIND_COST, key, nowIso(), request = body ?: return null))
    }

    /** Keeps a receipt and its picture for sending; null when it could not be kept. */
    internal suspend fun addReceipt(
        fileName: String,
        mime: String,
        bytes: ByteArray,
        note: String,
        bookId: String,
        assetId: String,
        key: String,
    ): String? {
        val folder = folder ?: return null
        // Read the outbox first: reading it removes pictures no item names, and this one has no item yet.
        ensureLoaded() ?: return null
        val id = newId()
        val file = "$id$BLOB"
        val payload = ReceiptPayload(fileName, mime, file, bytes.size.toLong(), note, bookId, assetId)
        val stored = withContext(Dispatchers.IO) { OfflineFiles.write(Path(folder, file), bytes) }
        if (!stored) return null
        val added = add(OutboxItem(id, KIND_RECEIPT, key, nowIso(), receipt = payload))
        if (added == null) withContext(Dispatchers.IO) { OfflineFiles.delete(Path(folder, file)) }
        return added
    }

    private suspend fun add(item: OutboxItem): String? {
        val owner = ensureLoaded() ?: return null
        val added =
            lock.withLock {
                if (app.offlineOwner() != owner) return@withLock false
                val next = mutableState.value.items + item
                if (!persist(owner, next)) return@withLock false
                mutableState.update { it.copy(items = next, unreachable = true) }
                true
            }
        if (!added) return null
        scheduleRetry()
        return item.id
    }

    /**
     * Puts [request] in place of the cost [id] and makes it pending again; false when there is no such cost or it is being
     * sent. The key stays, so that an attempt that did get through is not booked a second time, except after the server
     * said that the key stands for another entry: then the changed entry gets a new one. Fields of the old request that the forms
     * do not edit (the device's room, a defect, the bank transaction) are kept; the bank transaction not once it was refused.
     */
    internal suspend fun replaceCost(
        id: String,
        request: CostsCreateRequest,
    ): Boolean {
        val owner = ensureLoaded() ?: return false
        val changed =
            lock.withLock {
                val items = mutableState.value.items
                val old = items.firstOrNull { it.id == id }
                if (old == null || old.kind != KIND_COST || mutableState.value.sendingId == id || app.offlineOwner() != owner) {
                    return@withLock false
                }
                val fresh =
                    ApiHttp.JSON.encodeToJsonElement(
                        CostsCreateRequest.serializer(),
                        request.copy(idempotencyKey = null),
                    ) as? JsonObject
                val kept =
                    old.request
                        .orEmpty()
                        .filterKeys {
                            it in KEPT_FIELDS && !(it == "financeSuggestionId" && old.rejection?.detailCode == SUGGESTION_DECIDED)
                        }
                val body = JsonObject(kept + fresh.orEmpty())
                val key = if (old.rejection?.detailCode == KEY_REUSED) newIdempotencyKey() else old.key
                val next =
                    items.map {
                        if (it.id ==
                            id
                        ) {
                            it.copy(key = key, request = body, status = STATUS_PENDING, rejection = null)
                        } else {
                            it
                        }
                    }
                if (!persist(owner, next)) return@withLock false
                mutableState.update { it.copy(items = next) }
                true
            }
        return changed
    }

    /** Makes a rejected item pending again, for another try. False when there is no such item or it is not rejected. */
    internal suspend fun retry(id: String): Boolean {
        val owner = ensureLoaded() ?: return false
        return lock.withLock {
            val items = mutableState.value.items
            val old = items.firstOrNull { it.id == id }
            if (old == null || old.status != STATUS_REJECTED || app.offlineOwner() != owner) return@withLock false
            val next = items.map { if (it.id == id) it.copy(status = STATUS_PENDING, rejection = null) else it }
            if (!persist(owner, next)) return@withLock false
            mutableState.update { it.copy(items = next) }
            true
        }
    }

    /** Throws the item away, for good. False when there is no such item or it is being sent. */
    internal suspend fun discard(id: String): Boolean {
        val owner = ensureLoaded() ?: return false
        return lock.withLock {
            val items = mutableState.value.items
            val old = items.firstOrNull { it.id == id }
            if (old == null || mutableState.value.sendingId == id || app.offlineOwner() != owner) return@withLock false
            val next = items.filter { it.id != id }
            if (!persist(owner, next)) return@withLock false
            mutableState.update { it.copy(items = next) }
            deleteBlob(old)
            true
        }
    }

    internal fun itemOf(id: String): OutboxItem? = mutableState.value.items.firstOrNull { it.id == id }

    /**
     * Starts sending what waits, now: when the app comes forward, when the platform reports a connection, on a pull to
     * refresh and on "send now". Does nothing while a send is going on (it takes up what was added meanwhile) or when
     * nothing waits.
     */
    fun sendNow() {
        retryJob?.cancel()
        retryJob = null
        retries = 0
        app.background.launch { run() }
    }

    /** Forgets everything, on the device too, for a person who signs out. A send that is on its way ends without a trace. */
    internal suspend fun clear() {
        lock.withLock {
            generation++
            retryJob?.cancel()
            retryJob = null
            retries = 0
            loadedFor = null
            mutableState.value = OutboxState()
            val folder = folder ?: return@withLock
            withContext(Dispatchers.IO) { OfflineFiles.empty(folder) }
        }
    }

    private suspend fun run() {
        if (!sender.tryLock()) return
        try {
            val owner = ensureLoaded() ?: return
            val started = generation
            val tried = mutableSetOf<String>()
            var stopped = false
            while (!stopped) {
                if (generation != started || app.offlineOwner() != owner) return
                val item = mutableState.value.items.firstOrNull { it.status == STATUS_PENDING && it.id !in tried } ?: break
                tried += item.id
                val begun =
                    lock.withLock {
                        val still =
                            generation == started && mutableState.value.items.any { it.id == item.id && it.status == STATUS_PENDING }
                        if (still) mutableState.update { it.copy(sendingId = item.id) }
                        still
                    }
                if (!begun) continue
                val outcome =
                    try {
                        send(item)
                    } catch (e: CancellationException) {
                        mutableState.update { it.copy(sendingId = null) }
                        throw e
                    }
                stopped = settle(owner, started, item, outcome)
            }
            if (generation == started && mutableState.value.items.any { it.status == STATUS_PENDING }) scheduleRetry()
        } finally {
            sender.unlock()
        }
    }

    /** Applies what came of sending [item]; true when the run should stop (no answer from the server). */
    private suspend fun settle(
        owner: String,
        started: Int,
        item: OutboxItem,
        outcome: Outcome,
    ): Boolean {
        val sent = outcome is Outcome.Sent
        val stop =
            lock.withLock {
                if (generation != started) return@withLock true
                val items = mutableState.value.items
                when (outcome) {
                    is Outcome.Sent -> {
                        val next = items.filter { it.id != item.id }
                        persist(owner, next)
                        mutableState.update { it.copy(items = next, sendingId = null, unreachable = false) }
                        deleteBlob(item)
                        false
                    }
                    is Outcome.Rejected -> {
                        val next =
                            items.map {
                                if (it.id ==
                                    item.id
                                ) {
                                    it.copy(status = STATUS_REJECTED, rejection = outcome.rejection)
                                } else {
                                    it
                                }
                            }
                        persist(owner, next)
                        mutableState.update { it.copy(items = next, sendingId = null) }
                        false
                    }
                    Outcome.NoAnswer -> {
                        mutableState.update { it.copy(sendingId = null, unreachable = true) }
                        true
                    }
                }
            }
        if (sent) app.changed("costs")
        return stop
    }

    private suspend fun send(item: OutboxItem): Outcome =
        try {
            when (item.kind) {
                KIND_COST -> {
                    val body = JsonObject(item.request.orEmpty() + ("idempotencyKey" to JsonPrimitive(item.key)))
                    val answer =
                        app.http.json("POST", "/api/v1/costs", emptyList(), JsonObject.serializer(), body, JsonObject.serializer())
                    if ((answer["id"] as? JsonPrimitive)?.contentOrNull ==
                        null
                    ) {
                        throw ApiException(200, ApiException.INVALID_RESPONSE, "No entry")
                    }
                    Outcome.Sent
                }
                KIND_RECEIPT -> {
                    val payload = item.receipt
                    val bytes =
                        payload?.let { file ->
                            folder?.let { withContext(Dispatchers.IO) { OfflineFiles.read(Path(it, file.file)) } }
                        }
                    if (payload == null || bytes == null) {
                        Outcome.Rejected(Rejection("file_missing", null, tr("m_outbox_file_missing"), nowIso()))
                    } else {
                        postReceipt(
                            app,
                            payload.fileName,
                            payload.mime,
                            bytes,
                            payload.note,
                            payload.bookId,
                            payload.assetId,
                            item.key,
                            JsonObject.serializer(),
                        )
                        Outcome.Sent
                    }
                }
                else -> Outcome.Rejected(Rejection("unknown_kind", null, tr("m_outbox_unknown_kind"), nowIso()))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            outcomeOf(item, e)
        }

    private fun outcomeOf(
        item: OutboxItem,
        e: ApiException,
    ): Outcome =
        when {
            e.isUnreachable || e.code in NO_DECISION -> Outcome.NoAnswer
            else -> Outcome.Rejected(Rejection(e.code, e.detailCode, rejectionText(item, uiErrorOf(e)), nowIso()))
        }

    private fun rejectionText(
        item: OutboxItem,
        e: UiError,
    ): String =
        when {
            e.code == "conflict" && e.detailCode == KEY_REUSED ->
                tr(
                    if (item.kind ==
                        KIND_RECEIPT
                    ) {
                        "quick_error_key_used_receipt"
                    } else {
                        "quick_error_key_used"
                    },
                )
            item.kind == KIND_RECEIPT -> receiptErrorText(e) ?: e.message
            else -> e.message
        }

    private sealed interface Outcome {
        data object Sent : Outcome

        data object NoAnswer : Outcome

        data class Rejected(
            val rejection: Rejection,
        ) : Outcome
    }

    private fun scheduleRetry() {
        if (!autoRetry) return
        retryJob?.cancel()
        val wait = minOf(retryDelayMs shl minOf(retries, MAX_DOUBLINGS), MAX_RETRY_MS)
        retries++
        retryJob =
            app.background.launch {
                delay(wait)
                retryJob = null
                run()
            }
    }

    private fun readFromDisk(owner: String): List<OutboxItem> {
        val folder = folder ?: return emptyList()
        val file = index ?: return emptyList()
        val bytes = OfflineFiles.read(file)
        if (bytes == null) {
            OfflineFiles.list(folder).forEach { OfflineFiles.delete(it) }
            return emptyList()
        }
        val parsed =
            try {
                json.decodeFromString(OutboxFile.serializer(), bytes.decodeToString())
            } catch (e: SerializationException) {
                null
            } catch (e: IllegalArgumentException) {
                null
            }
        if (parsed == null || parsed.version != OUTBOX_VERSION) {
            // Written by another version of the app, or damaged: keep it where nobody reads it, and start empty.
            OfflineFiles.write(Path(folder, UNREADABLE), bytes)
            OfflineFiles.delete(file)
            return emptyList()
        }
        if (parsed.owner != owner) {
            OfflineFiles.list(folder).forEach { OfflineFiles.delete(it) }
            return emptyList()
        }
        val named = parsed.items.mapNotNull { it.receipt?.file }.toSet() + INDEX + UNREADABLE
        OfflineFiles.list(folder).filter { it.name !in named }.forEach { OfflineFiles.delete(it) }
        return parsed.items
    }

    private suspend fun persist(
        owner: String,
        items: List<OutboxItem>,
    ): Boolean {
        val file = index ?: return false
        val text = json.encodeToString(OutboxFile.serializer(), OutboxFile(OUTBOX_VERSION, owner, items))
        return withContext(Dispatchers.IO) { OfflineFiles.write(file, text.encodeToByteArray()) }
    }

    private suspend fun deleteBlob(item: OutboxItem) {
        val folder = folder ?: return
        val name = item.receipt?.file ?: return
        withContext(Dispatchers.IO) { OfflineFiles.delete(Path(folder, name)) }
    }

    private fun newId(): String = "o-" + newIdempotencyKey().take(ID_LENGTH)

    @OptIn(ExperimentalTime::class)
    private fun nowIso(): String = Instant.fromEpochMilliseconds(nowMillis()).toString()

    private companion object {
        const val FOLDER = "outbox"
        const val INDEX = "outbox.json"
        const val UNREADABLE = "outbox.unreadable.json"
        const val BLOB = ".bin"
        const val ID_LENGTH = 12
        const val FIRST_RETRY_MS = 30_000L
        const val MAX_RETRY_MS = 300_000L
        const val MAX_DOUBLINGS = 4
        const val KEY_REUSED = "idempotency_key_reused"
        const val SUGGESTION_DECIDED = "suggestion_decided"

        /** Answers that say nothing about the item: not the server's (a captive portal), a limit, a token that ran out. */
        val NO_DECISION = setOf(ApiException.INVALID_RESPONSE, "rate_limited", "unauthenticated")

        /** What the forms do not edit but a request may carry. */
        val KEPT_FIELDS = setOf("roomId", "defectId", "serviceLogId", "financeSuggestionId", "receiptTaskId")
    }
}
