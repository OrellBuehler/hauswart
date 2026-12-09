package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequest
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.uiErrorOf
import ch.orellbuehler.hauswart.feature.costs.fetchAllBooks
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.feature.costs.peopleOfBook
import ch.orellbuehler.hauswart.feature.costs.replayFix
import ch.orellbuehler.hauswart.feature.costs.replayNeedsHousehold
import ch.orellbuehler.hauswart.feature.costs.replayNeedsPeople
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.receipts.postReceipt
import ch.orellbuehler.hauswart.feature.receipts.receiptErrorText
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.io.files.Path
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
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
 * A receipt holds [receipt] and its picture in the file [ReceiptPayload.file] next to the index. The last four fields are
 * optional so that a file written before they existed reads as it was.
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
    /** Times the server answered with an error of its own that may pass (a 500 with its envelope); at [MAX_ATTEMPTS] the item is refused. */
    val attempts: Int = 0,
    /** Times in a row that sending it got no answer; from [MISS_CAP] on the items after it go first. */
    val misses: Int = 0,
    /** A send of it has started, so the server may have it already (under [key]). */
    val attempted: Boolean = false,
    /** It was changed after an attempt: if the server has the first version, the change has to be applied to it. */
    val edited: Boolean = false,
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

/**
 * Why an item was refused: the server's [code] and [detailCode] (or one of this file's own, [FILE_MISSING], [UNKNOWN_KIND],
 * [EDIT_NOT_APPLIED]) and a [message] for the codes that carry text of the server's. What is shown is worked out when it is
 * shown ([rejectionTextOf]), in the language of the moment.
 */
@Serializable
internal data class Rejection(
    val code: String,
    val detailCode: String? = null,
    val message: String,
    val at: String,
)

internal enum class OutboxWarning {
    /** A file of the outbox was written by another version of the app or is damaged: it was set aside, the outbox starts empty. */
    SetAside,

    /** The outbox could not be read from the device just now. Nothing was changed; the next try reads it again. */
    ReadFailed,
}

internal data class OutboxState(
    val items: List<OutboxItem> = emptyList(),
    /** The items that are on their way; they cannot be changed meanwhile. */
    val sending: Set<String> = emptySet(),
    /** The last attempt got no answer from the server. */
    val unreachable: Boolean = false,
    val warning: OutboxWarning? = null,
) {
    val sendingId: String? get() = sending.firstOrNull()
}

/** What came of a change to a waiting item. */
internal enum class Change {
    Done,

    /** There is no such item (sent or discarded meanwhile), it is on its way, or another person is signed in now. */
    Gone,

    /** The device did not take the write: nothing changed. */
    WriteFailed,
}

/** What came of [Outbox.submitCost] and [Outbox.submitReceipt]. */
internal sealed interface Submitted {
    /** The server took it; [id] is the entry or task it made. */
    class Sent(
        val id: String,
    ) : Submitted

    /** No answer: it is kept on the device and sent when the server can be reached again. */
    data object Queued : Submitted

    /** The server said no (or had an error of its own). The item is still in the outbox as [itemId]; whoever shows [error] discards it. */
    class Refused(
        val itemId: String,
        val error: ApiException,
    ) : Submitted

    /** It could not be kept (no folder, nobody signed in, the disk): the caller sends it directly, as without an outbox. */
    data object NotKept : Submitted

    /** [MAX_ITEMS] items wait already. */
    data object Full : Submitted
}

internal const val MAX_ITEMS = 200
internal const val MAX_ATTEMPTS = 3
internal const val MISS_CAP = 3
internal const val FILE_MISSING = "file_missing"
internal const val UNKNOWN_KIND = "unknown_kind"
internal const val EDIT_NOT_APPLIED = "edit_not_applied"
internal const val KEY_REUSED = "idempotency_key_reused"

/** What the person reads about a refused item, in the language of the moment. */
internal fun rejectionTextOf(item: OutboxItem): String {
    val rejection = item.rejection ?: return ""
    val receipt = item.kind == KIND_RECEIPT
    val receiptText =
        if (receipt) {
            receiptErrorText(
                UiError(rejection.message, rejection.code, emptyMap(), rejection.detailCode, null),
            )
        } else {
            null
        }
    return when {
        rejection.code == FILE_MISSING -> tr("m_outbox_file_missing")
        rejection.code == UNKNOWN_KIND -> tr("m_outbox_unknown_kind")
        rejection.code == EDIT_NOT_APPLIED -> tr("m_outbox_edit_not_applied")
        rejection.code == "conflict" && rejection.detailCode == KEY_REUSED ->
            tr(
                when {
                    receipt -> "quick_error_key_used_receipt"
                    item.edited -> "m_outbox_edited_key_reused"
                    else -> "quick_error_key_used"
                },
            )
        receiptText != null -> receiptText
        rejection.code == "invalid_request" || rejection.code == "conflict" -> rejection.message
        else -> uiErrorOf(ApiException(0, rejection.code, rejection.message)).message
    }
}

/**
 * What was entered without the server: new cost entries and receipts, kept on the device until the server takes them.
 *
 * **Storage.** `<directory>/outbox/outbox.json` (version, owner, items in the order they were entered) and one
 * `<item>.bin` per receipt, all written next to themselves and moved into place. The owner is server and user: an outbox
 * of another one is deleted unread, never sent. With no directory nothing can be stored ([addCost], [submitCost] and the
 * receipt equivalents say so) and the screens work as without an outbox.
 *
 * **Sessions.** A session that ends by itself (a 401 of the server, "sign in again") only [release]s the outbox: the files stay,
 * and the same person signing in to the same server finds the items again and they are sent. An explicit sign-out [clear]s
 * everything, after the person was asked.
 *
 * **Write ahead.** A form hands a new entry to [submitCost] (a receipt to [submitReceipt]): it is written to the device first
 * and then sent from the app's background scope, so that leaving the screen or the system ending the app mid-send loses nothing.
 * The result says whether the server took it, whether it waits now (no answer), or why it refused.
 *
 * **Sending** ([sendNow]) takes the items in order, one at a time, in the app's background scope. A send the server took (2xx,
 * also the answer to an idempotent repeat) removes the item. No answer from the server ([ApiException.isUnreachable], a
 * 429, a 401 of the server) keeps the item and stops: it tries again when the app comes forward, when the platform reports
 * a connection, on a pull to refresh, on "send now" and, while the app lives, after a few seconds, then 30 and so on. An
 * item that got no answer [MISS_CAP] times in a row goes behind the others. An error of the server's own (a 500 with its
 * envelope) is tried again up to [MAX_ATTEMPTS] times. Any other answer is the server's decision: the item is kept as
 * rejected, with the reason, until the person changes it ([replaceCost]), sends it again ([retry]) or discards it
 * ([discard]); it does not hold up the items after it. Sending needs the app to run: nothing is sent while it is closed.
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

    /** How long the wait between two attempts is from the second failure on; each further wait doubles, up to five minutes. */
    internal var retryDelayMs: Long = FIRST_RETRY_MS

    /** The wait after the first failure of a run: the connection that was just reported often is not usable yet. */
    internal var quickRetryMs: Long = QUICK_RETRY_MS

    /** Tests switch the timer off: their clock is virtual and would run every wait at once. */
    internal var autoRetry: Boolean = true

    /** Whether signing in sends what waits; tests that set up the server after signing in switch it off. */
    internal var sendOnSignIn: Boolean = true

    /** Tests act between the choice of the next item and the moment it is taken in hand. */
    internal var afterChoice: (suspend (String) -> Unit)? = null

    /**
     * Reads the outbox from the device if that has not happened for the person who is signed in; null when there is nobody,
     * no folder, or the files could not be read (then nothing was touched, [OutboxState.warning] says so, and the next call tries again).
     */
    internal suspend fun ensureLoaded(): String? {
        val owner = app.offlineOwner()
        if (owner == null || folder == null) return null
        if (loadedFor == owner) return owner
        return lock.withLock {
            if (loadedFor == owner) return@withLock owner
            when (val read = withContext(Dispatchers.IO) { readFromDisk(owner) }) {
                is Loaded.Items -> {
                    loadedFor = owner
                    mutableState.value = OutboxState(items = read.items, warning = read.warning)
                    owner
                }
                Loaded.Failed -> {
                    mutableState.update { it.copy(warning = OutboxWarning.ReadFailed) }
                    null
                }
            }
        }
    }

    /** Keeps a new cost entry for sending later; null when it could not be kept (no folder, nobody signed in, the disk, [MAX_ITEMS]). */
    internal suspend fun addCost(
        request: CostsCreateRequest,
        key: String,
    ): String? {
        val body = bodyOf(request) ?: return null
        val item = OutboxItem(newId(), KIND_COST, key, nowIso(), request = body)
        return (insert(item, sending = false) as? Inserted.Added)?.also { armTimer(advance = false) }?.id
    }

    /** Keeps a receipt and its picture for sending later; null when it could not be kept. */
    internal suspend fun addReceipt(
        fileName: String,
        mime: String,
        bytes: ByteArray,
        note: String,
        bookId: String,
        assetId: String,
        key: String,
    ): String? {
        val item = receiptItem(fileName, mime, bytes, note, bookId, assetId, key) ?: return null
        val added = insert(item, sending = false)
        if (added !is Inserted.Added) {
            deleteBlob(item)
            return null
        }
        armTimer(advance = false)
        return added.id
    }

    /**
     * Writes a new cost entry to the device and sends it now, from the app's background scope: the first attempt survives the
     * screen being left and the app being ended, and the entry is booked once however often it is sent (same [key]).
     */
    internal suspend fun submitCost(
        request: CostsCreateRequest,
        key: String,
    ): Submitted {
        val body = bodyOf(request) ?: return Submitted.NotKept
        return submit(OutboxItem(newId(), KIND_COST, key, nowIso(), request = body, attempted = true))
    }

    /** [submitCost] for a receipt and its picture. */
    internal suspend fun submitReceipt(
        fileName: String,
        mime: String,
        bytes: ByteArray,
        note: String,
        bookId: String,
        assetId: String,
        key: String,
    ): Submitted {
        val item = receiptItem(fileName, mime, bytes, note, bookId, assetId, key)?.copy(attempted = true) ?: return Submitted.NotKept
        val result = submit(item)
        if (result is Submitted.NotKept || result is Submitted.Full) deleteBlob(item)
        return result
    }

    private fun bodyOf(request: CostsCreateRequest): JsonObject? =
        ApiHttp.JSON.encodeToJsonElement(CostsCreateRequest.serializer(), request.copy(idempotencyKey = null)) as? JsonObject

    private suspend fun receiptItem(
        fileName: String,
        mime: String,
        bytes: ByteArray,
        note: String,
        bookId: String,
        assetId: String,
        key: String,
    ): OutboxItem? {
        val folder = folder ?: return null
        // Read the outbox first: reading it removes pictures no item names, and this one has no item yet.
        ensureLoaded() ?: return null
        val id = newId()
        val file = "$id$BLOB"
        val payload = ReceiptPayload(fileName, mime, file, bytes.size.toLong(), note, bookId, assetId)
        val stored = withContext(Dispatchers.IO) { OfflineFiles.write(Path(folder, file), bytes) }
        if (!stored) return null
        return OutboxItem(id, KIND_RECEIPT, key, nowIso(), receipt = payload)
    }

    private sealed interface Inserted {
        class Added(
            val id: String,
            val generation: Int,
        ) : Inserted

        data object Failed : Inserted

        data object Full : Inserted
    }

    private suspend fun insert(
        item: OutboxItem,
        sending: Boolean,
    ): Inserted {
        val owner = ensureLoaded() ?: return Inserted.Failed
        return lock.withLock {
            if (app.offlineOwner() != owner || loadedFor != owner) return@withLock Inserted.Failed
            val items = mutableState.value.items
            if (items.size >= MAX_ITEMS) return@withLock Inserted.Full
            val next = items + item
            if (!persist(owner, next)) return@withLock Inserted.Failed
            mutableState.update {
                // Kept for later means that the server could not be reached; one that is sent right away has not been tried yet.
                if (sending) it.copy(items = next, sending = it.sending + item.id) else it.copy(items = next, unreachable = true)
            }
            Inserted.Added(item.id, generation)
        }
    }

    private suspend fun submit(item: OutboxItem): Submitted {
        val owner = ensureLoaded() ?: return Submitted.NotKept
        val added =
            when (val result = insert(item, sending = true)) {
                is Inserted.Added -> result
                Inserted.Failed -> return Submitted.NotKept
                Inserted.Full -> return Submitted.Full
            }
        val done = CompletableDeferred<Outcome>()
        app.background.launch {
            try {
                val outcome = sendCatching(item)
                settle(owner, added.generation, item, outcome)
                done.complete(outcome)
            } catch (e: CancellationException) {
                done.cancel(e)
                throw e
            } catch (e: Exception) {
                mutableState.update { it.copy(sending = it.sending - item.id) }
                done.completeExceptionally(e)
            }
        }
        return when (val outcome = done.await()) {
            is Outcome.Sent -> Submitted.Sent(outcome.id)
            Outcome.NoAnswer -> {
                armTimer(advance = false)
                Submitted.Queued
            }
            is Outcome.Retry -> Submitted.Refused(item.id, outcome.error)
            is Outcome.Rejected ->
                Submitted.Refused(
                    item.id,
                    outcome.error ?: ApiException(0, outcome.rejection.code, outcome.rejection.message),
                )
        }
    }

    /**
     * Puts [request] in place of the cost [id] and makes it pending again. The key stays, so that an attempt that did get through
     * is not booked a second time, except after the server said that the key stands for another entry: then the changed entry
     * gets a new one. A change after an attempt is marked [OutboxItem.edited]: if the server has the first version, the change is
     * applied to it when the item is sent. Fields of the old request that the forms do not edit (the device's room, a defect,
     * the bank transaction) are kept; the bank transaction not once it was refused.
     */
    internal suspend fun replaceCost(
        id: String,
        request: CostsCreateRequest,
    ): Change {
        val owner = ensureLoaded() ?: return Change.Gone
        return lock.withLock {
            val items = mutableState.value.items
            val old = items.firstOrNull { it.id == id }
            if (old == null || old.kind != KIND_COST || id in mutableState.value.sending || app.offlineOwner() != owner) {
                return@withLock Change.Gone
            }
            val fresh = bodyOf(request).orEmpty()
            val kept =
                old.request
                    .orEmpty()
                    .filterKeys { it in KEPT_FIELDS && !(it == "financeSuggestionId" && old.rejection?.detailCode == SUGGESTION_DECIDED) }
            val renewed = old.rejection?.detailCode == KEY_REUSED
            val changed =
                old.copy(
                    key = if (renewed) newIdempotencyKey() else old.key,
                    request = JsonObject(kept + fresh),
                    status = STATUS_PENDING,
                    rejection = null,
                    attempts = 0,
                    misses = 0,
                    attempted = old.attempted && !renewed,
                    edited = (old.attempted || old.edited) && !renewed,
                )
            val next = items.map { if (it.id == id) changed else it }
            if (!persist(owner, next)) return@withLock Change.WriteFailed
            mutableState.update { it.copy(items = next) }
            Change.Done
        }
    }

    /** Makes a rejected item pending again, for another try. */
    internal suspend fun retry(id: String): Change {
        val owner = ensureLoaded() ?: return Change.Gone
        return lock.withLock {
            val items = mutableState.value.items
            val old = items.firstOrNull { it.id == id }
            if (old == null || old.status != STATUS_REJECTED || app.offlineOwner() != owner) return@withLock Change.Gone
            val next = items.map { if (it.id == id) it.copy(status = STATUS_PENDING, rejection = null, attempts = 0, misses = 0) else it }
            if (!persist(owner, next)) return@withLock Change.WriteFailed
            mutableState.update { it.copy(items = next) }
            Change.Done
        }
    }

    /** Throws the item away, for good. */
    internal suspend fun discard(id: String): Change {
        val owner = ensureLoaded() ?: return Change.Gone
        return lock.withLock {
            val items = mutableState.value.items
            val old = items.firstOrNull { it.id == id }
            if (old == null || id in mutableState.value.sending || app.offlineOwner() != owner) return@withLock Change.Gone
            val next = items.filter { it.id != id }
            if (!persist(owner, next)) return@withLock Change.WriteFailed
            mutableState.update { it.copy(items = next) }
            deleteBlob(old)
            Change.Done
        }
    }

    internal fun itemOf(id: String): OutboxItem? = mutableState.value.items.firstOrNull { it.id == id }

    /**
     * Starts sending what waits, now: when the app comes forward, when the platform reports a connection, after signing in, on
     * a pull to refresh and on "send now". Does nothing while a send is going on (it takes up what was added meanwhile) or when
     * nothing waits.
     */
    fun sendNow() {
        retryJob?.cancel()
        retryJob = null
        retries = 0
        app.background.launch { run() }
    }

    /** Sends what waits and returns when that is over, and when what a form had started has ended: asked before a sign-out. */
    internal suspend fun flush() {
        retryJob?.cancel()
        retryJob = null
        retries = 0
        sender.withLock { runLocked() }
        mutableState.first { it.sending.isEmpty() }
    }

    /**
     * The session ended without the person's say (a refused token, "sign in again"): forget what is in memory, keep the files.
     * Under the lock like [clear], so that it does not cut into a change that is half made or a load that is on its way.
     */
    internal suspend fun release() {
        lock.withLock {
            generation++
            retryJob?.cancel()
            retryJob = null
            retries = 0
            loadedFor = null
            mutableState.value = OutboxState()
        }
    }

    /** Forgets everything, on the device too, for a person who signed out and was asked. A send that is on its way ends without a trace. */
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
            runLocked()
        } finally {
            sender.unlock()
        }
    }

    private suspend fun runLocked() {
        val owner = ensureLoaded()
        if (owner == null) {
            if (folder != null && app.offlineOwner() != null) armTimer(advance = true)
            return
        }
        val started = generation
        val tried = mutableSetOf<String>()
        var stopped = false
        while (!stopped) {
            if (generation != started || app.offlineOwner() != owner) return
            val next = nextPending(tried) ?: break
            tried += next
            afterChoice?.invoke(next)
            val item = begin(owner, started, next) ?: continue
            val outcome = sendCatching(item)
            stopped = settle(owner, started, item, outcome)
        }
        if (generation == started && mutableState.value.items.any { it.status == STATUS_PENDING }) armTimer(advance = true)
    }

    /** The first waiting item that nobody has in hand, those that got no answer [MISS_CAP] times in a row last. */
    private fun nextPending(tried: Set<String>): String? {
        val state = mutableState.value
        val open = state.items.filter { it.status == STATUS_PENDING && it.id !in tried && it.id !in state.sending }
        return (open.firstOrNull { it.misses < MISS_CAP } ?: open.firstOrNull())?.id
    }

    /**
     * Takes the item [id] in hand: reads it again under the lock that marks it as sending, so that what is sent is what is
     * stored now (a change made since the choice was made is not lost), and records that an attempt starts.
     */
    private suspend fun begin(
        owner: String,
        started: Int,
        id: String,
    ): OutboxItem? =
        lock.withLock {
            if (generation != started) return@withLock null
            val state = mutableState.value
            if (id in state.sending) return@withLock null
            val item = state.items.firstOrNull { it.id == id && it.status == STATUS_PENDING } ?: return@withLock null
            val taken = if (item.attempted) item else item.copy(attempted = true)
            val items = if (taken === item) state.items else state.items.map { if (it.id == id) taken else it }
            if (taken !== item) persist(owner, items)
            mutableState.update { it.copy(items = items, sending = it.sending + id) }
            taken
        }

    private suspend fun sendCatching(item: OutboxItem): Outcome =
        try {
            send(item)
        } catch (e: CancellationException) {
            mutableState.update { it.copy(sending = it.sending - item.id) }
            throw e
        }

    /** Applies what came of sending [item]; true when the run should stop (no answer from the server). */
    private suspend fun settle(
        owner: String,
        started: Int,
        item: OutboxItem,
        outcome: Outcome,
    ): Boolean {
        val stop =
            lock.withLock {
                if (generation != started) return@withLock true
                val items = mutableState.value.items
                when (outcome) {
                    is Outcome.Sent -> {
                        val next = items.filter { it.id != item.id }
                        val written = persist(owner, next)
                        mutableState.update { it.copy(items = next, sending = it.sending - item.id, unreachable = false) }
                        // The index on the device still names the picture until it was written without it.
                        if (written) deleteBlob(item)
                        false
                    }
                    is Outcome.Rejected -> {
                        val next = changed(items, item.id) { it.copy(status = STATUS_REJECTED, rejection = outcome.rejection, misses = 0) }
                        persist(owner, next)
                        mutableState.update { it.copy(items = next, sending = it.sending - item.id, unreachable = false) }
                        false
                    }
                    is Outcome.Retry -> {
                        val attempts = (items.firstOrNull { it.id == item.id }?.attempts ?: item.attempts) + 1
                        val next =
                            changed(items, item.id) {
                                if (attempts >= MAX_ATTEMPTS) {
                                    it.copy(
                                        status = STATUS_REJECTED,
                                        rejection = rejectionOf(outcome.error),
                                        attempts = attempts,
                                        misses = 0,
                                    )
                                } else {
                                    it.copy(attempts = attempts, misses = 0)
                                }
                            }
                        persist(owner, next)
                        mutableState.update { it.copy(items = next, sending = it.sending - item.id, unreachable = false) }
                        false
                    }
                    Outcome.NoAnswer -> {
                        val next = changed(items, item.id) { it.copy(misses = it.misses + 1) }
                        persist(owner, next)
                        mutableState.update { it.copy(items = next, sending = it.sending - item.id, unreachable = true) }
                        true
                    }
                }
            }
        if (outcome is Outcome.Sent) app.changed("costs")
        return stop
    }

    private fun changed(
        items: List<OutboxItem>,
        id: String,
        change: (OutboxItem) -> OutboxItem,
    ): List<OutboxItem> = items.map { if (it.id == id) change(it) else it }

    private suspend fun send(item: OutboxItem): Outcome =
        try {
            when (item.kind) {
                KIND_COST -> sendCost(item)
                KIND_RECEIPT -> sendReceipt(item)
                else -> Outcome.Rejected(Rejection(UNKNOWN_KIND, null, "", nowIso()), null)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            outcomeOf(e)
        }

    private suspend fun sendCost(item: OutboxItem): Outcome {
        val body = JsonObject(item.request.orEmpty() + ("idempotencyKey" to JsonPrimitive(item.key)))
        val answer = app.http.jsonWithStatus("POST", "/api/v1/costs", emptyList(), JsonObject.serializer(), body, JsonObject.serializer())
        val id =
            (answer.value["id"] as? JsonPrimitive)?.contentOrNull
                ?: throw ApiException(answer.status, ApiException.INVALID_RESPONSE, "No entry")
        // 200 is the answer to a repeat: the server had the first version already, and notes, payee, tags and the like are not
        // part of what it compares (nor are payers, split and conversion the request leaves out), so a change of only those
        // would be lost without this. What cannot be said safely is refused, never dropped as sent.
        if (item.edited && answer.status == REPLAYED) {
            try {
                val patch =
                    replayPatch(item, answer.value)
                        ?: return Outcome.Rejected(Rejection("conflict", KEY_REUSED, "", nowIso()), null)
                app.http.json(
                    "PATCH",
                    "/api/v1/costs/${ApiHttp.segment(id)}",
                    emptyList(),
                    JsonObject.serializer(),
                    patch,
                    JsonObject.serializer(),
                )
            } catch (e: ApiException) {
                if (e.isUnreachable || e.code in NO_DECISION) throw e
                return Outcome.Rejected(Rejection(EDIT_NOT_APPLIED, e.detailCode, "", nowIso()), e)
            }
        }
        return Outcome.Sent(id)
    }

    /**
     * The `PATCH /costs/{id}` that makes the entry the server answered a repeat with ([answer]) what the edited [item] says: the fields
     * the server does not compare ([editOf]) and what the request leaves out of payers, split and conversion ([replayFix]). Null when
     * that cannot be said safely: the answer or the request cannot be read, or the people of the entry do not fit the book.
     */
    private suspend fun replayPatch(
        item: OutboxItem,
        answer: JsonObject,
    ): JsonObject? {
        val request = decodeOrNull(CostsCreateRequest.serializer(), JsonObject(item.request.orEmpty())) ?: return null
        val saved = decodeOrNull(CostEntry.serializer(), answer) ?: return null
        val household = if (replayNeedsHousehold(saved)) app.household.get().currency else null
        val everybody = if (replayNeedsPeople(request, saved)) everybodyOf(saved.bookId) else null
        val fix = replayFix(request, saved, household, everybody) ?: return null
        val fields = ApiHttp.JSON.encodeToJsonElement(CostsUpdateRequest.serializer(), fix) as? JsonObject ?: return null
        return JsonObject(editOf(item) + fields)
    }

    private fun <T> decodeOrNull(
        serializer: KSerializer<T>,
        element: JsonElement,
    ): T? =
        try {
            ApiHttp.JSON.decodeFromJsonElement(serializer, element)
        } catch (e: SerializationException) {
            null
        } catch (e: IllegalArgumentException) {
            null
        }

    /** Everybody who can bear an entry of the book now (those who are not archived); null when the book is not there. */
    private suspend fun everybodyOf(bookId: String): Set<String>? {
        val members = app.household.get().members
        val book = fetchAllBooks(app).firstOrNull { it.id == bookId } ?: return null
        return peopleOfBook(book, members).map { it.id }.toSet()
    }

    /** The fields of the request that the server does not compare on a repeat, as a `PATCH /costs/{id}` that overwrites them. */
    private fun editOf(item: OutboxItem): JsonObject {
        val request = item.request.orEmpty()
        val patch = mutableMapOf<String, JsonElement>()
        EDITABLE_CLEARABLE.forEach { patch[it] = request[it] ?: JsonNull }
        patch["tagIds"] = request["tagIds"] ?: JsonArray(emptyList())
        EDITABLE_PLAIN.forEach { name -> request[name]?.let { patch[name] = it } }
        return JsonObject(patch)
    }

    private suspend fun sendReceipt(item: OutboxItem): Outcome {
        val payload = item.receipt ?: return Outcome.Rejected(Rejection(FILE_MISSING, null, "", nowIso()), null)
        val folder = folder ?: return Outcome.NoAnswer
        val bytes =
            when (val read = withContext(Dispatchers.IO) { OfflineFiles.read(Path(folder, payload.file)) }) {
                is FileRead.Bytes -> read.bytes
                FileRead.Absent -> return Outcome.Rejected(Rejection(FILE_MISSING, null, "", nowIso()), null)
                FileRead.Failed -> return Outcome.NoAnswer
            }
        val answer =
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
        return Outcome.Sent((answer["id"] as? JsonPrimitive)?.contentOrNull.orEmpty())
    }

    private fun outcomeOf(e: ApiException): Outcome =
        when {
            e.isUnreachable || e.code in NO_DECISION -> Outcome.NoAnswer
            e.fromServer && e.status in SERVER_ERRORS -> Outcome.Retry(e)
            else -> Outcome.Rejected(rejectionOf(e), e)
        }

    private fun rejectionOf(e: ApiException): Rejection = Rejection(e.code, e.detailCode, uiErrorOf(e).message, nowIso())

    private sealed interface Outcome {
        class Sent(
            val id: String,
        ) : Outcome

        data object NoAnswer : Outcome

        /** An error of the server's own that may pass: tried again, up to [MAX_ATTEMPTS]. */
        class Retry(
            val error: ApiException,
        ) : Outcome

        class Rejected(
            val rejection: Rejection,
            val error: ApiException?,
        ) : Outcome
    }

    /**
     * Arms the timer for the next attempt, unless one is armed already and [advance] is false. A failed run advances the wait
     * (a few seconds after the first failure, then 30 seconds, doubling to five minutes); adding an item does not, so that five
     * entries made offline do not mean a five minute wait.
     */
    private fun armTimer(advance: Boolean) {
        if (!autoRetry) return
        if (!advance && retryJob != null) return
        retryJob?.cancel()
        val wait = if (retries == 0) quickRetryMs else minOf(retryDelayMs shl minOf(retries - 1, MAX_DOUBLINGS), MAX_RETRY_MS)
        if (advance) retries++
        retryJob =
            app.background.launch {
                delay(wait)
                retryJob = null
                run()
            }
    }

    private sealed interface Loaded {
        class Items(
            val items: List<OutboxItem>,
            val warning: OutboxWarning?,
        ) : Loaded

        data object Failed : Loaded
    }

    private fun readFromDisk(owner: String): Loaded {
        val folder = folder ?: return Loaded.Items(emptyList(), null)
        val file = index ?: return Loaded.Items(emptyList(), null)
        val bytes =
            when (val read = OfflineFiles.read(file)) {
                FileRead.Failed -> return Loaded.Failed
                FileRead.Absent -> {
                    removeStrays(folder, setOf(INDEX))
                    return Loaded.Items(emptyList(), null)
                }
                is FileRead.Bytes -> read.bytes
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
            // Written by another version of the app, or damaged: keep it where nobody reads it (never over an earlier one), and start empty.
            var aside = Path(folder, "$UNREADABLE_PREFIX-${nowMillis()}$SUFFIX")
            var n = 1
            while (OfflineFiles.exists(aside)) aside = Path(folder, "$UNREADABLE_PREFIX-${nowMillis()}-${n++}$SUFFIX")
            if (!OfflineFiles.write(aside, bytes)) return Loaded.Failed
            OfflineFiles.delete(file)
            return Loaded.Items(emptyList(), OutboxWarning.SetAside)
        }
        if (parsed.owner != owner) {
            OfflineFiles.empty(folder)
            return Loaded.Items(emptyList(), null)
        }
        removeStrays(folder, parsed.items.mapNotNull { it.receipt?.file }.toSet() + INDEX)
        return Loaded.Items(parsed.items, null)
    }

    /** Deletes the files that no item names, unless an index was set aside: its pictures are named by nobody and may be wanted. */
    private fun removeStrays(
        folder: Path,
        named: Set<String>,
    ) {
        val files = OfflineFiles.list(folder)
        if (files.any { it.name.startsWith(UNREADABLE_PREFIX) }) return
        files.filter { it.name !in named }.forEach { OfflineFiles.delete(it) }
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
        const val UNREADABLE_PREFIX = "outbox.unreadable"
        const val SUFFIX = ".json"
        const val BLOB = ".bin"
        const val ID_LENGTH = 12
        const val QUICK_RETRY_MS = 5_000L
        const val FIRST_RETRY_MS = 30_000L
        const val MAX_RETRY_MS = 300_000L
        const val MAX_DOUBLINGS = 4
        const val SUGGESTION_DECIDED = "suggestion_decided"
        const val REPLAYED = 200
        val SERVER_ERRORS = 500..599

        /** Answers that say nothing about the item: not the server's (a captive portal), a limit, a token that ran out. */
        val NO_DECISION = setOf(ApiException.INVALID_RESPONSE, "rate_limited", "unauthenticated")

        /** What the forms do not edit but a request may carry. */
        val KEPT_FIELDS = setOf("roomId", "defectId", "serviceLogId", "financeSuggestionId", "receiptTaskId")

        /** Fields a repeat does not compare that the form can empty (an absent one in the request means empty). */
        val EDITABLE_CLEARABLE = listOf("payee", "notes", "assetId")

        /** Fields a repeat does not compare that the request carries only when they are set. */
        val EDITABLE_PLAIN = listOf("countsAsExpense", "deductible")
    }
}
