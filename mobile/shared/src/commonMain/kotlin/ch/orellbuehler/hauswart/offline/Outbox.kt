package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequest
import ch.orellbuehler.hauswart.core.ALREADY_SETTLED
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.uiErrorOf
import ch.orellbuehler.hauswart.feature.attachments.postAttachment
import ch.orellbuehler.hauswart.feature.costs.fetchAllBooks
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.feature.costs.peopleOfBook
import ch.orellbuehler.hauswart.feature.costs.replayFix
import ch.orellbuehler.hauswart.feature.costs.replayNeedsHousehold
import ch.orellbuehler.hauswart.feature.costs.replayNeedsPeople
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.receipts.ReceiptFuel
import ch.orellbuehler.hauswart.feature.receipts.postReceipt
import ch.orellbuehler.hauswart.feature.receipts.receiptErrorText
import ch.orellbuehler.hauswart.feature.receipts.receiptFieldText
import ch.orellbuehler.hauswart.feature.vehicles.OdometerRefusal
import ch.orellbuehler.hauswart.feature.vehicles.odometerRefusalOf
import ch.orellbuehler.hauswart.feature.vehicles.odometerRefusalText
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.io.IOException
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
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
 * A receipt holds [receipt] and its picture in the file [ReceiptPayload.file] next to the index; a fuel receipt is one with
 * [ReceiptPayload.fuel]. The last four fields are optional so that a file written before they existed reads as it was.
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
    /** Kind [KIND_REQUEST]: the address of the `POST` and its JSON body (without the key, see [keyInBody]). */
    val path: String? = null,
    val body: JsonObject? = null,
    /** The body also carries the key as `idempotencyKey` (the endpoint has a field of its own for it). */
    val keyInBody: Boolean = false,
    /** The topics to tell the screens when it got through. */
    val topics: List<String> = emptyList(),
    /** What it acts on (`tasks/<id>`), so that the screen of it can say that something waits. */
    val target: String? = null,
    val label: OutboxLabel? = null,
    /** Pictures that go to the entity the request made, after it exists. */
    val files: List<RequestFile> = emptyList(),
    /** The id of the entity the request made, once the server took it: a send after a restart goes on with [files] from there. */
    val createdId: String? = null,
    /** How many of [files] the server took already. */
    val uploaded: Int = 0,
    /** A body field (`completedAt`) that a send of an item that waited long adds with [createdAt] when the body has none: see [OutboxRequest.stampField]. */
    val stampField: String? = null,
    /** Only files: [createdId] is the thing they belong to, which exists already, so there is no request to send (see [OutboxRequest.existingId]). */
    val standalone: Boolean = false,
    /** What else the copy on the device fetches again once it got through, see [OutboxRequest.invalidates]. */
    val invalidates: String? = null,
)

/** The request of the item made something that exists on the server and its files are still on their way (or were refused). */
internal val OutboxItem.partial: Boolean get() = createdId != null && files.isNotEmpty() && !standalone

/** How many bytes of pictures and files the items hold on the device. */
internal fun bytesHeld(items: List<OutboxItem>): Long = items.sumOf { item -> (item.receipt?.size ?: 0L) + item.files.sumOf { it.size } }

@Serializable
internal data class ReceiptPayload(
    val fileName: String,
    val mime: String,
    /** The name of the file with the bytes, in the outbox folder. */
    val file: String,
    val size: Long,
    val note: String = "",
    val bookId: String = "",
    /** The device of a plain receipt, the car of a fuel receipt. */
    val assetId: String = "",
    /** Set for a fuel receipt only; absent in a file written before there were any, which reads as a plain receipt. */
    val fuel: ReceiptFuel? = null,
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
    /** The reading of the vehicle that was in the way of a refused odometer reading (`details.reading`), so that the text names it in the person's language. */
    val reading: RejectedReading? = null,
    /** The first field the server named in its refusal, so that a receipt says it in the person's language. */
    val field: String? = null,
)

@Serializable
internal data class RejectedReading(
    val value: Double,
    val date: String,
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
    /**
     * Items the server refused to a form that waits for the answer: the form shows the refusal and discards the item at once, so hints on
     * the thing it was for do not show it (in memory only; after a restart such an item is an ordinary refused one).
     */
    val handed: Set<String> = emptySet(),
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
    /** The server took it; [id] is the entry or task it made (empty when the answer of a request has none), [answer] what it said. */
    class Sent(
        val id: String,
        val answer: JsonElement? = null,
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

    /** The pictures and files that wait would be more than [MAX_BLOB_BYTES]. */
    data object FullBytes : Submitted
}

internal const val MAX_ITEMS = 200

/** The most bytes of pictures and files that wait on the device (receipts and the files of requests together). */
internal const val MAX_BLOB_BYTES = 100L * 1024 * 1024
internal const val MAX_ATTEMPTS = 3
internal const val MISS_CAP = 3
internal const val FILE_MISSING = "file_missing"
internal const val UNKNOWN_KIND = "unknown_kind"
internal const val EDIT_NOT_APPLIED = "edit_not_applied"
internal const val KEY_REUSED = "idempotency_key_reused"

/** The `details.code` of a refused odometer reading (`ODOMETER_REFUSAL_CODES` of the server). */
private val ODOMETER_REFUSALS = setOf("lower_than_previous", "higher_than_next")
internal const val IN_PROGRESS = "idempotency_in_progress"
internal const val NO_OWNER = "no_owner"

/**
 * Whether a refused item may be sent again as it is. Not a request the server refused as `idempotency_key_reused`: the key stands
 * for another request there (or the same one under other privileges, which the server counts as another request), so the same
 * key gets the same answer, and a new key could carry the action out a second time when the first attempt was carried out
 * under the old privileges. The person checks the state and discards it.
 */
internal fun canSendAgain(item: OutboxItem): Boolean =
    item.status == STATUS_REJECTED && !(item.kind == KIND_REQUEST && item.rejection?.detailCode == KEY_REUSED)

/** What the person reads about a refused item, in the language of the moment. */
internal fun rejectionTextOf(item: OutboxItem): String {
    val rejection = item.rejection ?: return ""
    val receipt = item.kind == KIND_RECEIPT
    val request = item.kind == KIND_REQUEST
    val receiptText =
        if (receipt) {
            receiptErrorText(
                UiError(rejection.message, rejection.code, emptyMap(), rejection.detailCode, null),
            )
        } else {
            null
        }
    val text = rejectionBaseText(item, rejection, receipt, request, receiptText)
    return when {
        !item.partial -> text
        item.kind == KIND_COST -> tr("m_outbox_receipt_missing", "message" to text)
        else -> tr("m_outbox_photos_missing", "message" to text)
    }
}

private fun rejectionBaseText(
    item: OutboxItem,
    rejection: Rejection,
    receipt: Boolean,
    request: Boolean,
    receiptText: String?,
): String =
    when {
        rejection.code == FILE_MISSING -> tr("m_outbox_file_missing")
        rejection.code == UNKNOWN_KIND -> tr("m_outbox_unknown_kind")
        rejection.code == EDIT_NOT_APPLIED -> tr("m_outbox_edit_not_applied")
        rejection.code == NO_OWNER -> tr("m_outbox_no_owner")
        rejection.code == "conflict" && rejection.detailCode == KEY_REUSED ->
            tr(
                when {
                    receipt -> "quick_error_key_used_receipt"
                    request -> "m_outbox_request_key_reused"
                    item.edited -> "m_outbox_edited_key_reused"
                    else -> "quick_error_key_used"
                },
            )
        receiptText != null -> receiptText
        rejection.reading != null && rejection.detailCode in ODOMETER_REFUSALS ->
            againHint(
                item,
                odometerRefusalText(
                    OdometerRefusal(rejection.detailCode.orEmpty(), "", rejection.reading.value, rejection.reading.date),
                    item.receipt?.fuel?.unit ?: item.label?.params?.get("unit") ?: "km",
                    canForce = false,
                ),
            )
        receipt && rejection.code == "invalid_request" && receiptFieldOf(item, rejection) != null ->
            againHint(item, receiptFieldOf(item, rejection).orEmpty())
        rejection.detailCode == "settlement_receiver_only" -> tr("settlement_receiver_only")
        rejection.code == "conflict" && rejection.detailCode == "suggestion_decided" -> tr("finance_conflict")
        rejection.code == "conflict" && rejection.detailCode == ALREADY_SETTLED -> tr("task_already_settled")
        rejection.code == "invalid_request" || rejection.code == "conflict" -> rejection.message
        else -> uiErrorOf(ApiException(0, rejection.code, rejection.message)).message
    }

/** The words for the field of a receipt the server refused, null when it has none. */
private fun receiptFieldOf(
    item: OutboxItem,
    rejection: Rejection,
): String? = rejection.field?.let { receiptFieldText(it, item.receipt?.fuel != null) }

/** A queued fuel receipt cannot be changed: what to do with a refused one. */
private fun againHint(
    item: OutboxItem,
    text: String,
): String = if (item.receipt?.fuel == null) text else "$text ${tr("m_outbox_receipt_again")}"

/**
 * What was entered without the server: new cost entries and receipts and generic `POST`s ([OutboxRequest]: a task completed,
 * say), kept on the device until the server takes them.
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
 * ([discard]); it does not hold up the items after it. A request answered with `idempotency_in_progress` (the first try is still
 * running on the server) is no answer either. The app sends while it runs ([sendNow]); with it closed the platforms send in the
 * background ([sendAndWait]: Android `OutboxWorker`, iOS background tasks), when the system lets them.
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

    /**
     * The folder in which another process of the app (the share sheet of the iPhone, `feature/sharing`) keeps its outboxes, a folder of
     * its own for each time it was opened; null when there is none. A run takes over what they could not send, and a sign-out that
     * discards clears them too.
     */
    @Volatile
    var handover: String? = null

    @Volatile
    private var loadedFor: String? = null

    @Volatile
    private var generation = 0

    @Volatile
    private var retryJob: Job? = null

    @Volatile
    private var retries = 0

    /** The server asked to wait before the next attempt at the item [Hold.id]: until [Hold.untilMs] on [clock]. It lapses with the item. */
    private class Hold(
        val id: String,
        val untilMs: Long,
    )

    @Volatile
    private var hold: Hold? = null

    /** Another run was asked for while one was going on: the one that goes on takes it up, so that no trigger is lost. */
    @Volatile
    internal var again = false
        private set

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

    /** Tests act when a run found nothing more to send and is about to leave. */
    internal var runEnding: (suspend () -> Unit)? = null

    /** Tests act inside the part of [settle] that must not be cut short, before it writes. */
    internal var inSettle: (suspend () -> Unit)? = null

    /** Milliseconds since the epoch; tests move it to age an item. */
    internal var clock: () -> Long = { nowMillis() }

    /** How long the timer would wait the last time it was asked (tests read it; it is set when the timer is off, too). */
    internal var lastWaitMs: Long? = null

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
        fuel: ReceiptFuel? = null,
    ): String? {
        val item = receiptItem(fileName, mime, bytes, note, bookId, assetId, key, fuel) ?: return null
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
     * screen being left and the app being ended, and the entry is booked once however often it is sent (same [key]). [uploads] (its
     * receipt) go to the entry once it exists, as with a request ([OutboxRequest.uploads]).
     */
    internal suspend fun submitCost(
        request: CostsCreateRequest,
        key: String,
        uploads: List<OutboxUpload> = emptyList(),
    ): Submitted {
        val body = bodyOf(request) ?: return Submitted.NotKept
        val id = newId()
        val files = if (uploads.isEmpty()) emptyList() else takeAll(id, uploads) ?: return Submitted.NotKept
        val result = submitItem(OutboxItem(id, KIND_COST, key, nowIso(), request = body, attempted = true, files = files))
        if (result is Submitted.NotKept || result is Submitted.Full || result is Submitted.FullBytes) giveBack(uploads, files)
        return result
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
        fuel: ReceiptFuel? = null,
    ): Submitted {
        val item =
            receiptItem(fileName, mime, bytes, note, bookId, assetId, key, fuel)?.copy(attempted = true) ?: return Submitted.NotKept
        val result = submitItem(item)
        if (result is Submitted.NotKept || result is Submitted.Full || result is Submitted.FullBytes) deleteBlob(item)
        return result
    }

    /** Keeps [request] for sending later; null when it could not be kept (no folder, nobody signed in, the disk, [MAX_ITEMS]). */
    internal suspend fun add(request: OutboxRequest): String? {
        val item = requestItem(request, attempted = false) ?: return null
        val added = insert(item, sending = false)
        if (added !is Inserted.Added) {
            giveBack(request.uploads, item.files)
            return null
        }
        armTimer(advance = false)
        return added.id
    }

    /**
     * [submitCost] for any [OutboxRequest]: written to the device first under its key, then sent from the app's background scope.
     * [Submitted.Sent] carries the server's answer.
     */
    internal suspend fun submit(request: OutboxRequest): Submitted {
        val item = requestItem(request, attempted = true) ?: return Submitted.NotKept
        val result = submitItem(item)
        if (result is Submitted.NotKept || result is Submitted.Full || result is Submitted.FullBytes) giveBack(request.uploads, item.files)
        return result
    }

    private suspend fun requestItem(
        request: OutboxRequest,
        attempted: Boolean,
    ): OutboxItem? {
        val id = newId()
        val files = takeAll(id, request.uploads) ?: return null
        return OutboxItem(
            id,
            KIND_REQUEST,
            request.key,
            nowIso(),
            attempted = attempted,
            path = if (request.existingId == null) request.path else null,
            body = if (request.existingId == null) request.body else null,
            keyInBody = request.keyInBody,
            topics = request.topics,
            target = request.target,
            label = request.label,
            files = files,
            stampField = request.stampField,
            createdId = request.existingId,
            standalone = request.existingId != null,
            invalidates = request.invalidates,
        )
    }

    /** Puts the files of [uploads] into the outbox folder for the item [id]; null, with every file given back, when one did not work. */
    private suspend fun takeAll(
        id: String,
        uploads: List<OutboxUpload>,
    ): List<RequestFile>? {
        val folder = folder ?: return null
        // Read the outbox first: reading it removes files no item names, and these have no item yet.
        ensureLoaded() ?: return null
        val files = mutableListOf<RequestFile>()
        uploads.forEachIndexed { n, upload ->
            val name = "$id-$n$BLOB"
            val size = withContext(Dispatchers.IO) { take(upload, Path(folder, name)) }
            if (size == null) {
                giveBack(uploads, files)
                return null
            }
            files += RequestFile(upload.ownerType, upload.fileName, upload.mime, name, size)
        }
        return files
    }

    /** Puts the file of [upload] at [target] (written, or moved from its draft) and says how large it is; null when that did not work. */
    private fun take(
        upload: OutboxUpload,
        target: Path,
    ): Long? {
        val source = upload.sourcePath
        if (source == null) {
            val bytes = upload.bytes ?: return null
            return if (OfflineFiles.write(target, bytes)) bytes.size.toLong() else null
        }
        return try {
            val size = SystemFileSystem.metadataOrNull(Path(source))?.size ?: return null
            SystemFileSystem.createDirectories(target.parent ?: return null)
            SystemFileSystem.atomicMove(Path(source), target)
            size
        } catch (e: IOException) {
            null
        }
    }

    /**
     * Undoes [takeAll] for an item that was not kept: the blobs of [files] go back to the drafts they were moved from (a form that
     * can still send directly needs them), the ones that were written from bytes are deleted.
     */
    private suspend fun giveBack(
        uploads: List<OutboxUpload>,
        files: List<RequestFile>,
    ) {
        val folder = folder ?: return
        withContext(Dispatchers.IO) {
            files.forEachIndexed { n, file ->
                val blob = Path(folder, file.file)
                val source = uploads.getOrNull(n)?.sourcePath
                if (source == null) {
                    OfflineFiles.delete(blob)
                } else {
                    try {
                        SystemFileSystem.atomicMove(blob, Path(source))
                    } catch (e: IOException) {
                        OfflineFiles.delete(blob)
                    }
                }
            }
        }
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
        fuel: ReceiptFuel?,
    ): OutboxItem? {
        val folder = folder ?: return null
        // Read the outbox first: reading it removes pictures no item names, and this one has no item yet.
        ensureLoaded() ?: return null
        val id = newId()
        val file = "$id$BLOB"
        val payload = ReceiptPayload(fileName, mime, file, bytes.size.toLong(), note, bookId, assetId, fuel)
        val stored = withContext(Dispatchers.IO) { OfflineFiles.write(Path(folder, file), bytes) }
        if (!stored) return null
        return OutboxItem(id, KIND_RECEIPT, key, nowIso(), receipt = payload)
    }

    private sealed interface Inserted {
        class Added(
            val id: String,
            val generation: Int,
            /** An earlier item for the same target still waits: this one waits behind it and is sent by a run, in order. */
            val behind: Boolean = false,
        ) : Inserted

        data object Failed : Inserted

        data object Full : Inserted

        data object FullBytes : Inserted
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
            // The cap is for what an item adds: one without files still goes in when an upgrade left the folder over the cap.
            val adds = bytesHeld(listOf(item))
            if (adds > 0 && bytesHeld(items) + adds > blobCap) return@withLock Inserted.FullBytes
            // what is done to one thing is sent in the order it was done: an earlier action on the same thing that still waits goes first
            val behind = sending && item.target != null && items.any { it.target == item.target && it.status == STATUS_PENDING }
            val stored = if (behind) item.copy(attempted = false) else item
            val next = items + stored
            if (!persist(owner, next)) return@withLock Inserted.Failed
            mutableState.update {
                // Kept for later means that the server could not be reached; one that is sent right away has not been tried yet.
                if (behind) {
                    it.copy(items = next)
                } else if (sending) {
                    it.copy(items = next, sending = it.sending + item.id)
                } else {
                    it.copy(items = next, unreachable = true)
                }
            }
            Inserted.Added(item.id, generation, behind)
        }
    }

    private suspend fun submitItem(item: OutboxItem): Submitted {
        val owner = ensureLoaded() ?: return Submitted.NotKept
        val added =
            when (val result = insert(item, sending = true)) {
                is Inserted.Added -> result
                Inserted.Failed -> return Submitted.NotKept
                Inserted.Full -> return Submitted.Full
                Inserted.FullBytes -> return Submitted.FullBytes
            }
        if (added.behind) {
            // an earlier action on the same thing is still waiting: this one is kept and sent by a run, after it
            armTimer(advance = false)
            app.background.launch { run() }
            return Submitted.Queued
        }
        val done = CompletableDeferred<Outcome>()
        app.background.launch {
            try {
                val outcome = sendCatching(item)
                settle(owner, added.generation, item, outcome, form = true)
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
            is Outcome.Sent -> Submitted.Sent(outcome.id, outcome.answer)
            Outcome.NoAnswer, is Outcome.Busy -> {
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
            // The entry is on the server, only its receipt waits: there is nothing left to change here.
            if (old.createdId != null) return@withLock Change.Gone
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
            if (!canSendAgain(old)) return@withLock Change.Gone
            val next = items.map { if (it.id == id) it.copy(status = STATUS_PENDING, rejection = null, attempts = 0, misses = 0) else it }
            if (!persist(owner, next)) return@withLock Change.WriteFailed
            mutableState.update { it.copy(items = next) }
            Change.Done
        }
    }

    /**
     * Throws the item away, for good. With [giveBack] (per file of the item, the path it was moved from, null for none) a form that is
     * still open gets its files back instead of losing them with the item (the server refused the create: the person corrects it and sends again).
     */
    internal suspend fun discard(
        id: String,
        giveBack: List<String?> = emptyList(),
    ): Change {
        val owner = ensureLoaded() ?: return Change.Gone
        return lock.withLock {
            val items = mutableState.value.items
            val old = items.firstOrNull { it.id == id }
            if (old == null || id in mutableState.value.sending || app.offlineOwner() != owner) return@withLock Change.Gone
            val next = items.filter { it.id != id }
            if (!persist(owner, next)) return@withLock Change.WriteFailed
            mutableState.update { it.copy(items = next, handed = it.handed - id) }
            if (hold?.id == id) hold = null
            val folder = folder
            if (folder != null && giveBack.isNotEmpty()) {
                withContext(Dispatchers.IO) {
                    old.files.forEachIndexed { n, file ->
                        val source = giveBack.getOrNull(n) ?: return@forEachIndexed
                        try {
                            SystemFileSystem.atomicMove(Path(folder, file.file), Path(source))
                        } catch (e: IOException) {
                            OfflineFiles.delete(Path(folder, file.file))
                        }
                    }
                }
            }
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

    /**
     * Sends what waits and calls [onDone] with how many items are still waiting to be sent (refused ones are not counted) when that
     * is over: for the background runs of the platforms, which must say whether to try again later. Swift calls this.
     */
    fun sendAndWait(onDone: (Int) -> Unit) {
        app.background.launch { onDone(sendAndCount()) }
    }

    /**
     * [sendAndWait] for a coroutine (an Android worker). The send runs in the app's background scope and is only awaited here: a
     * caller that is cancelled (the network dropped, the work was stopped) leaves an item that is on its way to settle, not hanging.
     */
    suspend fun sendAndCount(): Int {
        app.background.launch { flush() }.join()
        return mutableState.value.items.count { it.status == STATUS_PENDING }
    }

    /** The most bytes of pictures and files that may wait ([MAX_BLOB_BYTES]; tests lower it). */
    internal var blobCap: Long = MAX_BLOB_BYTES

    /** Whether there is a folder to keep anything in (without one every [submit] says [Submitted.NotKept]). */
    internal val canKeep: Boolean get() = folder != null

    /** Whether the server could not be reached by the last attempt (a worker retries later then, else it is done). */
    val unreachable: Boolean get() = mutableState.value.unreachable

    /** How many items wait to be sent now (not the refused ones). */
    val pendingCount: Int get() = mutableState.value.items.count { it.status == STATUS_PENDING }

    /**
     * How many items wait for a later run, as it changes: for the Android app that plans its background work by it. An item that a
     * send is working on does not count, nor do the ones behind it while the server answers (an action that gets through
     * online never plans anything). What counts: items that were kept without sending or got no answer (the last attempt got none),
     * and items the server answered with an error of its own that may pass (`attempts` above 0).
     */
    val waitingForLater: Flow<Int>
        get() =
            mutableState
                .map { s ->
                    s.items.count { it.status == STATUS_PENDING && it.id !in s.sending && (s.unreachable || it.attempts > 0) }
                }.distinctUntilChanged()

    /** Sends what waits and returns when that is over, and when what a form had started has ended: asked before a sign-out. */
    internal suspend fun flush() {
        retryJob?.cancel()
        retryJob = null
        retries = 0
        sender.withLock {
            again = false
            runLocked()
        }
        // A trigger that came while this held the lock found it taken and left; it is taken up here.
        if (again) run()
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
            hold = null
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
            hold = null
            mutableState.value = OutboxState()
            withContext(Dispatchers.IO) {
                folder?.let { OfflineFiles.empty(it) }
                handedOver().forEach { remove(it) }
            }
        }
    }

    /**
     * Sends what waits, unless a run is going on: then that one takes it up. The flag is set before the lock is tried and read again
     * after it was given back, so that a trigger which finds the lock taken by a run that is just finishing is never lost.
     */
    private suspend fun run() {
        again = true
        while (again && sender.tryLock()) {
            try {
                again = false
                runLocked()
            } finally {
                sender.unlock()
            }
        }
    }

    private suspend fun runLocked() {
        val owner = ensureLoaded()
        if (owner == null) {
            if (folder != null && app.offlineOwner() != null) armTimer(advance = true)
            return
        }
        takeOver(owner)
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
            stopped = settle(owner, started, item, outcome, form = false)
        }
        runEnding?.invoke()
        if (generation == started && mutableState.value.items.any { it.status == STATUS_PENDING }) armTimer(advance = true)
    }

    /** The outbox folders in [handover]. */
    private fun handedOver(): List<Path> = handover?.let { OfflineFiles.list(Path(it)) }.orEmpty().map { Path(it, FOLDER) }

    /** Deletes an outbox folder of [handover] with everything in it. */
    private fun remove(from: Path) {
        OfflineFiles.empty(from)
        OfflineFiles.delete(from)
        from.parent?.let { OfflineFiles.delete(it) }
    }

    /**
     * Takes over what waits in the outboxes of [handover], each item under its key: one that the server has already is not booked again.
     * The files are copied and the originals deleted once the item is stored here, so an app that ends in between does it again. An
     * item without its files was taken over before (the other process wrote its list again meanwhile). What does not fit here stays
     * for a later run, and what belongs to another person is deleted unread.
     */
    private suspend fun takeOver(owner: String) {
        for (from in withContext(Dispatchers.IO) { handedOver() }) {
            val index = Path(from, INDEX)
            // Without a list the other process is only about to write its first item.
            val left = withContext(Dispatchers.IO) { outboxAt(index) } ?: continue
            if (left.owner != owner) {
                withContext(Dispatchers.IO) { remove(from) }
                continue
            }
            val taken = left.items.filter { takeOverItem(it, from) }
            val ids = taken.map { it.id }.toSet()
            withContext(Dispatchers.IO) {
                val rest = outboxAt(index)?.items.orEmpty().filter { it.id !in ids }
                if (rest.isEmpty()) {
                    OfflineFiles.delete(index)
                } else if (taken.isNotEmpty()) {
                    OfflineFiles.write(index, textOf(owner, rest).encodeToByteArray())
                }
                taken.flatMap { blobsOf(it) }.forEach { OfflineFiles.delete(Path(from, it)) }
                if (OfflineFiles.list(from).isEmpty()) remove(from)
            }
        }
    }

    /** True when [item] is done with in the folder [from]: it is stored here now, or was before. */
    private suspend fun takeOverItem(
        item: OutboxItem,
        from: Path,
    ): Boolean {
        val folder = folder ?: return false
        if (itemOf(item.id) != null) return true
        val blobs = blobsOf(item)
        val copied =
            withContext(Dispatchers.IO) {
                blobs.map { name ->
                    when (val read = OfflineFiles.read(Path(from, name))) {
                        is FileRead.Bytes -> OfflineFiles.write(Path(folder, name), read.bytes)
                        FileRead.Absent -> return@withContext null
                        FileRead.Failed -> false
                    }
                }
            } ?: return true
        if (copied.all { it } && insert(item, sending = false) is Inserted.Added) return true
        deleteBlob(item)
        return false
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

    /**
     * Applies what came of sending [item]; true when the run should stop (no answer from the server). It is not cut short by a
     * cancellation of whoever sends: the item and the file are changed together, or the item stays `sending` in memory for good.
     * An error of the server's own that may pass ([Outcome.Retry]) of a send a form waits for ([form]) refuses the item at once: the
     * form shows the error and discards it, and a run that goes on meanwhile must not send it again in between.
     */
    private suspend fun settle(
        owner: String,
        started: Int,
        item: OutboxItem,
        outcome: Outcome,
        form: Boolean,
    ): Boolean {
        val stop =
            withContext(NonCancellable) {
                lock.withLock {
                    inSettle?.invoke()
                    if (generation != started) return@withLock true
                    if (outcome !is Outcome.Busy && hold?.id == item.id) hold = null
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
                            val next =
                                changed(items, item.id) { it.copy(status = STATUS_REJECTED, rejection = outcome.rejection, misses = 0) }
                            persist(owner, next)
                            // The form can correct what the server refused and send it again; not what a refused file leaves behind
                            // after the request made its entry: that stays in the outbox, where it says the entry exists.
                            val handed = form && next.firstOrNull { it.id == item.id }?.partial != true
                            mutableState.update {
                                it.copy(
                                    items = next,
                                    sending = it.sending - item.id,
                                    unreachable = false,
                                    handed = if (handed) it.handed + item.id else it.handed,
                                )
                            }
                            false
                        }
                        is Outcome.Retry -> {
                            val attempts = (items.firstOrNull { it.id == item.id }?.attempts ?: item.attempts) + 1
                            val next =
                                changed(items, item.id) {
                                    if (form || attempts >= MAX_ATTEMPTS) {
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
                            val after = next.firstOrNull { it.id == item.id }
                            val refused = after?.status == STATUS_REJECTED && after.partial != true
                            mutableState.update {
                                it.copy(
                                    items = next,
                                    sending = it.sending - item.id,
                                    unreachable = false,
                                    handed = if (form && refused) it.handed + item.id else it.handed,
                                )
                            }
                            false
                        }
                        Outcome.NoAnswer -> {
                            val next = changed(items, item.id) { it.copy(misses = it.misses + 1) }
                            persist(owner, next)
                            mutableState.update { it.copy(items = next, sending = it.sending - item.id, unreachable = true) }
                            true
                        }
                        is Outcome.Busy -> {
                            hold = Hold(item.id, clock() + (outcome.seconds ?: 0L) * MS_PER_SECOND)
                            mutableState.update { it.copy(sending = it.sending - item.id, unreachable = true) }
                            true
                        }
                    }
                }
            }
        if (outcome is Outcome.Sent) {
            if (item.kind == KIND_REQUEST) {
                item.target?.let { app.replica.invalidate(it) }
                item.invalidates?.let { app.replica.invalidate(it) }
            } else {
                invalidateCosts(item)
            }
            val topics = if (item.kind == KIND_REQUEST) item.topics else listOf("costs")
            app.changed(*topics.toTypedArray())
        }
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
                KIND_REQUEST -> sendRequest(item)
                else -> Outcome.Rejected(Rejection(UNKNOWN_KIND, null, "", nowIso()), null)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            outcomeOf(e)
        }

    private fun invalidateCosts(item: OutboxItem) {
        val book = (item.request?.get("bookId") as? JsonPrimitive)?.contentOrNull
        app.replica.invalidate("costs/${if (book.isNullOrEmpty()) "all" else book}")
    }

    private suspend fun sendCost(item: OutboxItem): Outcome {
        if (item.createdId != null) return sendFiles(item, item.createdId)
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
        if (item.files.isEmpty()) return Outcome.Sent(id)
        progress(item.id, id, 0)
        // The entry exists now: the screens show it without waiting for its receipt.
        invalidateCosts(item)
        app.changed("costs")
        return sendFiles(item, id)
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

    private suspend fun sendRequest(item: OutboxItem): Outcome {
        var answer: JsonElement? = null
        var created = item.createdId
        if (created == null) {
            val path = item.path ?: return Outcome.Rejected(Rejection(UNKNOWN_KIND, null, "", nowIso()), null)
            val base = item.body ?: JsonObject(emptyMap())
            val stamped = stampedBody(item, base)
            val reply =
                try {
                    postRequest(item, path, stamped)
                } catch (e: ApiException) {
                    // A device clock that runs ahead can make the entered time look like the future to the server: then the
                    // action is recorded for the time of the send, as it would be without the stamp.
                    val field = item.stampField
                    if (stamped !== base && field != null && field in e.fieldErrors) postRequest(item, path, base) else throw e
                }
            answer = reply.value
            val made = (answer as? JsonObject)?.get("id")?.let { (it as? JsonPrimitive)?.contentOrNull }
            if (item.files.isEmpty()) return Outcome.Sent(made.orEmpty(), answer)
            created = made ?: return Outcome.Rejected(Rejection(NO_OWNER, null, "", nowIso()), null)
            progress(item.id, created, 0)
            // What the request made exists now: the screens show it without waiting for the pictures.
            app.changed(*item.topics.toTypedArray())
        }
        return sendFiles(item, created, answer)
    }

    /** Sends the files of [item] that the server does not have yet to [created], the thing its request made; [answered] is what it said then. */
    private suspend fun sendFiles(
        item: OutboxItem,
        created: String,
        answered: JsonElement? = null,
    ): Outcome {
        var answer = answered
        val folder = folder ?: return Outcome.NoAnswer
        for (n in item.uploaded until item.files.size) {
            val file = item.files[n]
            val bytes =
                when (val read = withContext(Dispatchers.IO) { OfflineFiles.read(Path(folder, file.file)) }) {
                    is FileRead.Bytes -> read.bytes
                    FileRead.Absent -> return Outcome.Rejected(Rejection(FILE_MISSING, null, "", nowIso()), null)
                    FileRead.Failed -> return Outcome.NoAnswer
                }
            val stored =
                postAttachment(
                    app,
                    file.ownerType,
                    created,
                    file.fileName,
                    file.mime,
                    bytes,
                    null,
                    null,
                    "${item.key}:f$n",
                    JsonElement.serializer(),
                )
            // Files alone have no request whose answer is wanted: the answer is the (last) file's, so that a store can show it.
            if (item.standalone) answer = stored
            progress(item.id, created, n + 1)
        }
        return Outcome.Sent(created, answer)
    }

    private suspend fun postRequest(
        item: OutboxItem,
        path: String,
        body: JsonObject,
    ) = app.http.jsonWithStatus(
        "POST",
        path,
        emptyList(),
        JsonObject.serializer(),
        if (item.keyInBody) JsonObject(body + ("idempotencyKey" to JsonPrimitive(item.key))) else body,
        JsonElement.serializer(),
        listOf(ApiHttp.IDEMPOTENCY_KEY to item.key),
    )

    /**
     * The body to send: when the item opted in ([OutboxItem.stampField]) and has waited longer than [STAMP_AFTER_MS], the time it was
     * made is added as that field (what the person did on Monday is not recorded for Wednesday). Only for a key in the body: the
     * header's key compares the body, so a body that differs between two attempts would be another request to the server.
     * An item sent promptly is sent as it was, so a device clock that is a little fast changes nothing.
     */
    private fun stampedBody(
        item: OutboxItem,
        base: JsonObject,
    ): JsonObject {
        val field = item.stampField ?: return base
        if (!item.keyInBody || field in base) return base
        val madeAt =
            try {
                Instant.parse(item.createdAt)
            } catch (e: IllegalArgumentException) {
                return base
            }
        if (clock() - madeAt.toEpochMilliseconds() <= STAMP_AFTER_MS) return base
        return JsonObject(base + (field to JsonPrimitive(madeAt.toString())))
    }

    /** Remembers that the server made [createdId] and took [uploaded] files, so that a send after a restart goes on from there. */
    private suspend fun progress(
        id: String,
        createdId: String,
        uploaded: Int,
    ) {
        val owner = app.offlineOwner() ?: return
        withContext(NonCancellable) {
            lock.withLock {
                if (app.offlineOwner() != owner || loadedFor != owner) return@withLock
                val next = changed(mutableState.value.items, id) { it.copy(createdId = createdId, uploaded = uploaded) }
                persist(owner, next)
                mutableState.update { it.copy(items = next) }
            }
        }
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
                payload.fuel,
                JsonObject.serializer(),
            )
        return Outcome.Sent((answer["id"] as? JsonPrimitive)?.contentOrNull.orEmpty())
    }

    private fun outcomeOf(e: ApiException): Outcome =
        when {
            e.status == CONFLICT && e.detailCode == IN_PROGRESS -> Outcome.Busy(holdOf(e))
            e.isUnreachable || e.code in NO_DECISION -> Outcome.NoAnswer
            e.fromServer && e.status in SERVER_ERRORS -> Outcome.Retry(e)
            else -> Outcome.Rejected(rejectionOf(e), e)
        }

    /** The seconds the server asks to wait (`Retry-After`, or `details.retryAfterSeconds`), null when it did not say. */
    private fun holdOf(e: ApiException): Long? =
        e.retryAfterSeconds ?: ((e.details as? JsonObject)?.get("retryAfterSeconds") as? JsonPrimitive)?.contentOrNull?.toLongOrNull()

    private fun rejectionOf(e: ApiException): Rejection =
        Rejection(
            e.code,
            e.detailCode,
            uiErrorOf(e).message,
            nowIso(),
            odometerRefusalOf(e)?.let { RejectedReading(it.value, it.date) },
            e.fieldErrors.keys.firstOrNull(),
        )

    private sealed interface Outcome {
        class Sent(
            val id: String,
            val answer: JsonElement? = null,
        ) : Outcome

        data object NoAnswer : Outcome

        /** The server is still working on the first try of this request (`idempotency_in_progress`): wait [seconds], then ask again. */
        class Busy(
            val seconds: Long?,
        ) : Outcome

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
        val asked = hold
        val held = asked?.takeIf { h -> mutableState.value.items.any { it.id == h.id && it.status == STATUS_PENDING } }
        if (asked != null && held == null) hold = null
        if (autoRetry && !advance && retryJob?.isActive == true && held == null) return
        val base = if (retries == 0) quickRetryMs else minOf(retryDelayMs shl minOf(retries - 1, MAX_DOUBLINGS), MAX_RETRY_MS)
        val wait = maxOf(base, held?.let { it.untilMs - clock() } ?: 0L)
        lastWaitMs = wait
        if (!autoRetry) return
        hold = null
        retryJob?.cancel()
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
        val parsed = parsed(bytes)
        if (parsed == null) {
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
        removeStrays(folder, parsed.items.flatMap { blobsOf(it) }.toSet() + INDEX)
        return Loaded.Items(parsed.items, null)
    }

    /** What the index [bytes] says; null when it is damaged or of another version. */
    private fun parsed(bytes: ByteArray): OutboxFile? =
        try {
            json.decodeFromString(OutboxFile.serializer(), bytes.decodeToString()).takeIf { it.version == OUTBOX_VERSION }
        } catch (e: SerializationException) {
            null
        } catch (e: IllegalArgumentException) {
            null
        }

    /** The outbox another process keeps at [file]; null when there is none or it cannot be read now. */
    private fun outboxAt(file: Path): OutboxFile? = OfflineFiles.bytes(file)?.let { parsed(it) }

    /** The names of the files that hold the pictures of [item]. */
    private fun blobsOf(item: OutboxItem): List<String> = listOfNotNull(item.receipt?.file) + item.files.map { it.file }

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
        val text = textOf(owner, items)
        return withContext(Dispatchers.IO) { OfflineFiles.write(file, text.encodeToByteArray()) }
    }

    private fun textOf(
        owner: String,
        items: List<OutboxItem>,
    ): String = json.encodeToString(OutboxFile.serializer(), OutboxFile(OUTBOX_VERSION, owner, items))

    private suspend fun deleteBlob(item: OutboxItem) {
        val folder = folder ?: return
        val names = blobsOf(item)
        if (names.isEmpty()) return
        withContext(Dispatchers.IO) { names.forEach { OfflineFiles.delete(Path(folder, it)) } }
    }

    private fun newId(): String = "o-" + newIdempotencyKey().take(ID_LENGTH)

    @OptIn(ExperimentalTime::class)
    private fun nowIso(): String = Instant.fromEpochMilliseconds(clock()).toString()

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
        const val CONFLICT = 409
        const val MS_PER_SECOND = 1000L
        const val STAMP_AFTER_MS = 5 * 60 * 1000L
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
