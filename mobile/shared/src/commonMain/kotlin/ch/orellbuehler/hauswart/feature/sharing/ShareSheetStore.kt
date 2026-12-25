package ch.orellbuehler.hauswart.feature.sharing

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.attachments.attachmentRequest
import ch.orellbuehler.hauswart.feature.attachments.postAttachment
import ch.orellbuehler.hauswart.feature.attachments.uploadProblem
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.feature.defects.fetchAllDefects
import ch.orellbuehler.hauswart.feature.files.fileMime
import ch.orellbuehler.hauswart.feature.files.formatBytes
import ch.orellbuehler.hauswart.feature.files.isPdfMime
import ch.orellbuehler.hauswart.feature.inventory.fetchAllAssets
import ch.orellbuehler.hauswart.feature.receipts.postReceipt
import ch.orellbuehler.hauswart.feature.receipts.receiptErrorText
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OfflineFiles
import ch.orellbuehler.hauswart.offline.Submitted
import ch.orellbuehler.hauswart.offline.newRequestKey
import ch.orellbuehler.hauswart.offline.sendOrQueue
import ch.orellbuehler.hauswart.platform.DeviceInfo
import ch.orellbuehler.hauswart.platform.MemoryStore
import ch.orellbuehler.hauswart.session.Session
import io.ktor.client.HttpClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.withContext
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.json.JsonElement

/** The most files one share takes; the share sheet of the platform is not offered for more. */
const val SHARE_FILES_MAX = 10

const val SHARE_TO_RECEIPTS = "receipt"
const val SHARE_TO_DEVICE = "asset"
const val SHARE_TO_DEFECT = "defect"

/** One file that was shared, as the sheet lists it. */
data class ShareFileRow(
    val id: Int,
    val name: String,
    val sizeText: String,
    val pdf: Boolean,
    /** Why this file is not sent; null for one that is. */
    val problem: String?,
)

/** A device or a defect the files can go to. */
data class SharePlaceRow(
    val id: String,
    val title: String,
    val detail: String,
)

data class ShareSheetState(
    /** False: the app has to be opened first, to sign in. */
    val signedIn: Boolean,
    /** The platform is still handing over what was shared. */
    val reading: Boolean = true,
    val files: List<ShareFileRow> = emptyList(),
    val target: String = SHARE_TO_RECEIPTS,
    val note: String = "",
    val query: String = "",
    /** The devices or defects that match [query]; empty while the target is the receipts. */
    val places: List<SharePlaceRow> = emptyList(),
    /** The server is being asked for them. */
    val loadingPlaces: Boolean = false,
    val placeId: String? = null,
    val canSend: Boolean = false,
    val sending: Boolean = false,
    val error: String? = null,
    /** Set once everything is sent, or kept for later: what to tell the person before the sheet closes. */
    val doneText: String? = null,
    /** With [doneText]: the server could not be reached, the app sends it when it runs next. */
    val kept: Boolean = false,
)

/**
 * The share sheet: takes the files another app shares and sends them to the receipts, a device or a defect. It runs in a process of
 * its own with an app of its own ([shareApp]), which has the session of [ShareFeed] and an outbox in the folder both processes
 * can open. What the server does not take now stays there, and the app sends it (`Outbox.handover`).
 */
class ShareSheetStore internal constructor(
    private val app: HauswartApp?,
    places: SharePlaces?,
) : Store<ShareSheetState>(
        ShareSheetState(
            signedIn =
                app
                    ?.session
                    ?.state
                    ?.value
                    ?.signedIn == true,
        ),
    ) {
    /**
     * [access] and [places] are the texts of [ShareFeed]; [directory] is the folder for what cannot be sent now (`Outbox.handover` of
     * the app), null when there is none: then nothing is kept, and a send without a connection fails.
     */
    constructor(
        access: String?,
        places: String?,
        directory: String?,
        device: DeviceInfo,
    ) : this(shareApp(readShared(access), directory, device, HauswartApp.defaultClient()), readShared<SharePlaces>(places)) {
        if (app == null) I18n.locale = device.language
    }

    private class SharedFile(
        val id: Int,
        val path: String,
        val name: String,
        val mime: String,
        val size: Long,
        var problem: String?,
    ) {
        var key = newIdempotencyKey()
        var sentAs: List<String>? = null
        var done = false
    }

    private var files = emptyList<SharedFile>()
    private var known = places?.takeIf { it.owner == app?.offlineOwner() }
    private var asked = false

    /** A file that was shared: a copy at [path] that the platform made and deletes when the sheet closes. */
    fun add(
        path: String,
        name: String,
        mime: String?,
    ) {
        val size = SystemFileSystem.metadataOrNull(Path(path))?.size ?: 0
        val type = fileMime(mime, name)
        files = files + SharedFile(files.size, path, name, type, size, uploadProblem(name, type, size))
        show()
    }

    /** A file that was shared but that the other app did not hand over. */
    fun addUnreadable(name: String) {
        files = files + SharedFile(files.size, "", name, "", 0, tr("m_attach_cannot_read"))
        show()
    }

    /** Everything that was shared was added. */
    fun allAdded() {
        show { it.copy(reading = false) }
    }

    /** The files go to [target] ([SHARE_TO_RECEIPTS], [SHARE_TO_DEVICE] or [SHARE_TO_DEFECT]). */
    fun choose(target: String) {
        if (current.sending || target == current.target) return
        show { it.copy(target = target, placeId = null, query = "", error = null) }
        if (target != SHARE_TO_RECEIPTS) refreshPlaces()
    }

    fun search(query: String) {
        show { it.copy(query = query) }
    }

    fun pick(placeId: String) {
        if (current.sending) return
        show { it.copy(placeId = placeId, error = null) }
    }

    fun write(note: String) {
        update { it.copy(note = note) }
    }

    fun send() {
        val app = app ?: return
        val state = current
        if (!state.canSend) return
        // The chosen one as it is now: the list may be replaced while the files are on their way.
        val place = placesOf(state.target).firstOrNull { it.id == state.placeId }
        show { it.copy(sending = true, error = null) }
        // In the app's scope: a sheet that is closed lets the request that is on its way finish, for as long as the process lives.
        launchIn(app.background, { e -> failed(e) }) {
            var kept = false
            for (file in files.filter { it.problem == null && !it.done }) {
                val bytes = withContext(Dispatchers.IO) { OfflineFiles.bytes(Path(file.path)) }
                if (bytes == null) {
                    file.problem = tr("m_attach_cannot_read")
                    continue
                }
                if (deliver(app, file, bytes, state, place, kept)) kept = true
                file.done = true
            }
            val count = files.count { it.done }
            val text =
                when {
                    count == 0 -> null
                    !kept -> tr("m_share_sent", "count" to count)
                    app.session.state.value.signedIn -> tr("m_share_kept")
                    else -> tr("m_share_kept_sign_in")
                }
            show { it.copy(sending = false, doneText = text, kept = kept) }
        }
    }

    /**
     * Sends one file; true when the server could not be reached and it waits on the device. With [offline] a file before it got no
     * answer: this one is kept without another try, which would take as long again.
     */
    private suspend fun deliver(
        app: HauswartApp,
        file: SharedFile,
        bytes: ByteArray,
        state: ShareSheetState,
        place: SharePlace?,
        offline: Boolean,
    ): Boolean {
        val note = state.note.trim()
        // One key for one request: a file that goes somewhere else after a refusal is another request.
        val identity = listOf(state.target, state.placeId.orEmpty(), note)
        if (file.sentAs != null && file.sentAs != identity) file.key = newIdempotencyKey()
        file.sentAs = identity
        if (place == null) {
            if (offline && app.outbox.addReceipt(file.name, file.mime, bytes, note, "", "", file.key) != null) return true
            return deliverReceipt(app, file, bytes, note)
        }
        val request = attachmentRequest(state.target, place.id, place.title, file.name, file.mime, bytes, file.key)
        if (offline && app.household.idempotency && app.outbox.add(request) != null) return true
        val delivery =
            sendOrQueue(app, request, JsonElement.serializer()) {
                postAttachment(app, state.target, place.id, file.name, file.mime, bytes, null, null, null, JsonElement.serializer())
            }
        return delivery is Delivery.Queued
    }

    private suspend fun deliverReceipt(
        app: HauswartApp,
        file: SharedFile,
        bytes: ByteArray,
        note: String,
    ): Boolean =
        when (val outcome = app.outbox.submitReceipt(file.name, file.mime, bytes, note, "", "", file.key)) {
            is Submitted.Sent -> false
            Submitted.Queued -> true
            is Submitted.Refused -> {
                app.outbox.discard(outcome.itemId)
                throw outcome.error
            }
            // Nothing can be kept, but the server may still answer.
            Submitted.NotKept, Submitted.Full, Submitted.FullBytes -> {
                postReceipt(app, file.name, file.mime, bytes, note, "", "", file.key, null, JsonElement.serializer())
                false
            }
        }

    private fun failed(e: UiError) {
        show { it.copy(sending = false, error = receiptErrorText(e) ?: e.message) }
    }

    /** Asks the server for the devices and defects once: one that was added a moment ago may be missing in what the app left. */
    private fun refreshPlaces() {
        val app = app ?: return
        val owner = app.offlineOwner() ?: return
        if (asked) return
        asked = true
        update { it.copy(loadingPlaces = true) }
        launch({ e ->
            asked = false
            // What the app left is offered without a word; with nothing to offer the person learns why.
            update { it.copy(loadingPlaces = false, error = if (placesOf(it.target).isEmpty()) e.message else it.error) }
        }) {
            known = sharePlaces(owner, fetchAllAssets(app), fetchAllDefects(app))
            show { it.copy(loadingPlaces = false) }
        }
    }

    private fun placesOf(target: String): List<SharePlace> =
        when (target) {
            SHARE_TO_DEVICE -> known?.assets.orEmpty()
            SHARE_TO_DEFECT -> known?.defects.orEmpty()
            else -> emptyList()
        }

    /** Shows [change], and what follows from it and from the files: the places that match, and whether something can be sent. */
    private fun show(change: (ShareSheetState) -> ShareSheetState = { it }) {
        update { before ->
            val state = change(before)
            val words =
                state.query
                    .lowercase()
                    .split(' ')
                    .filter { it.isNotEmpty() }
            val places =
                placesOf(state.target)
                    .filter { place -> words.all { it in "${place.title} ${place.detail}".lowercase() } }
                    .map { SharePlaceRow(it.id, it.title, it.detail) }
            val placed = state.target == SHARE_TO_RECEIPTS || placesOf(state.target).any { it.id == state.placeId }
            state.copy(
                files = files.map { ShareFileRow(it.id, it.name, formatBytes(it.size), isPdfMime(it.mime), it.problem) },
                places = places,
                canSend =
                    state.signedIn &&
                        !state.reading &&
                        !state.sending &&
                        state.doneText == null &&
                        placed &&
                        files.any { it.problem == null && !it.done },
            )
        }
    }
}

/**
 * The app of one share sheet: the session of [access], nothing kept for offline use but an outbox in a folder of its own in
 * [directory]. The system may open the next sheet in the same process while this one still sends, and two outboxes must not
 * write one list. It does not try again by itself: that is for the app, which takes over what is left.
 */
internal fun shareApp(
    access: ShareAccess?,
    directory: String?,
    device: DeviceInfo,
    client: HttpClient,
): HauswartApp? {
    if (access == null) return null
    val secure = MemoryStore()
    val settings = MemoryStore()
    Session(secure, settings).apply {
        setServer(access.server)
        signIn(access.token, access.user)
    }
    val own = directory?.let { Path(it, newRequestKey()).toString() }
    val app = HauswartApp(secure, settings, device, client, outboxDirectory = own)
    app.outbox.autoRetry = false
    app.locale = access.locale
    app.household.assume(access.features)
    return app
}
