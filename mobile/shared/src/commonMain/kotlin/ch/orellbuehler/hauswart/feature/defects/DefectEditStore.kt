package ch.orellbuehler.hauswart.feature.defects

import ch.orellbuehler.hauswart.FEATURE_IDEMPOTENCY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.DefectDetail
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.feature.attachments.uploadAttachment
import ch.orellbuehler.hauswart.feature.attachments.uploadProblem
import ch.orellbuehler.hauswart.feature.contacts.ContactKeys
import ch.orellbuehler.hauswart.feature.contacts.fetchAllContacts
import ch.orellbuehler.hauswart.feature.files.fileMime
import ch.orellbuehler.hauswart.feature.files.formatBytes
import ch.orellbuehler.hauswart.feature.inventory.assets
import ch.orellbuehler.hauswart.feature.inventory.rooms
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.HouseholdKeys
import ch.orellbuehler.hauswart.offline.OfflineFiles
import ch.orellbuehler.hauswart.offline.OutboxUpload
import ch.orellbuehler.hauswart.offline.Submitted
import ch.orellbuehler.hauswart.offline.bytesHeld
import ch.orellbuehler.hauswart.offline.newRequestKey
import ch.orellbuehler.hauswart.offline.partial
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.datetime.DatePeriod
import kotlinx.datetime.plus
import kotlinx.io.files.Path
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Every field of the defect form as typed; dates are `YYYY-MM-DD` or empty, ids are empty for none. */
@Serializable
data class DefectForm(
    val title: String = "",
    val details: String = "",
    val severity: String = "medium",
    val roomId: String = "",
    val assetId: String = "",
    val locationDetail: String = "",
    val discoveredOn: String = "",
    val contactId: String = "",
    /** `auto` (from the handover date), `manual` or `none`. */
    val deadlineMode: String = DEADLINE_MODE_NONE,
    val deadlineDate: String = "",
)

/** The form as text, for the state Android keeps when it ends the process (while the camera is open, for example). */
fun savedTextOf(form: DefectForm): String = ApiHttp.JSON.encodeToString(DefectForm.serializer(), form)

fun defectFormOf(saved: String): DefectForm = ApiHttp.JSON.decodeFromString(DefectForm.serializer(), saved)

data class DefectEditState(
    val isNew: Boolean,
    val loading: Boolean = true,
    val loadError: UiError? = null,
    val initial: DefectForm? = null,
    /** The number of the defect being edited; 0 for a new one. */
    val number: Long = 0,
    val today: String = "",
    val rooms: List<DefectChoice> = emptyList(),
    val assets: List<DefectChoice> = emptyList(),
    val contacts: List<DefectChoice> = emptyList(),
    val severities: List<DefectChoice> = emptyList(),
    val deadlineModes: List<DefectChoice> = emptyList(),
    /** There is no contact to choose from. */
    val noContacts: Boolean = false,
    /** The household's handover date and the months of its deadline: what the automatic deadline is made of. */
    val handoverDate: String? = null,
    val deadlineMonths: Int = 0,
    val saving: Boolean = false,
    val error: UiError? = null,
    /** Messages per field of the request (`title`, `discoveredOn`, `deadlineDate`, ...). */
    val fieldErrors: Map<String, String> = emptyMap(),
    val savedId: String? = null,
    /** A new defect was kept on the device (no server): the screen says so and closes; it shows as waiting above the list. */
    val queued: Boolean = false,
    /** "Offline. Stand: ..." while the choices of the form are the copy on the device, else null. */
    val offlineText: String? = null,
    /** Photos can be added (a new defect, against a server that takes the `Idempotency-Key`): they are sent to the defect once it exists. */
    val photosEnabled: Boolean = false,
    /** The photos chosen for the new defect, in the order they are sent. */
    val photos: List<DefectPhoto> = emptyList(),
    /** Why the last photo was not taken (type, size, the room left on the device); null otherwise. */
    val photoError: String? = null,
) {
    /** A field in "Weitere Angaben" has an error, also one the server reported: the section has to be open. */
    val moreHasError: Boolean
        get() = anyErrorIn(fieldErrors, setOf("locationDetail", "discoveredOn", "responsibleContactId", "deadlineDate", "deadlineSource"))

    private val defaultDeadlineMode get() = if (handoverDate != null) DEADLINE_MODE_AUTO else DEADLINE_MODE_NONE

    /** How many of the fields in "Weitere Angaben" hold something other than what a new defect starts with. */
    fun moreFilled(form: DefectForm): Int =
        countFilled(
            form.locationDetail.isNotBlank(),
            form.discoveredOn.isNotEmpty() && form.discoveredOn != today,
            form.contactId.isNotEmpty(),
            form.deadlineMode != defaultDeadlineMode,
        )

    /**
     * The line under "Weitere Angaben" for the deadline, which decides whether there is a reminder: "Frist 12.03.2027, aus dem
     * Übergabedatum", "Frist 12.03.2027" for a date typed in, "Keine Frist, keine Erinnerung".
     */
    fun moreSummary(form: DefectForm): String =
        when {
            form.deadlineMode == DEADLINE_MODE_AUTO && handoverDate != null ->
                tr("defect_more_summary_auto", "date" to Dates.format(autoDeadline(handoverDate, deadlineMonths)))
            form.deadlineMode == DEADLINE_MODE_MANUAL ->
                if (Dates.isValid(form.deadlineDate)) tr("defect_more_summary_date", "date" to Dates.format(form.deadlineDate)) else ""
            else -> tr("defect_more_summary_none")
        }
}

/** A photo chosen for a new defect: a draft file on the device ([path]), not bytes in memory; saving hands the file to the outbox. */
data class DefectPhoto(
    val name: String,
    val mime: String,
    val size: Long,
    /** The draft file (see `DraftFiles`): where a platform writes a photo it took or picked, and what a restored form finds again. */
    val path: String = "",
)

/** The most photos one new defect takes. */
const val DEFECT_PHOTOS_MAX = 10

/** Records a defect ([id] null) or edits one; [assetId] and [roomId] preset a new one. */
class DefectEditStore(
    private val app: HauswartApp,
    private val id: String?,
    private val assetId: String?,
    private val roomId: String?,
) : Store<DefectEditState>(DefectEditState(isNew = id == null)) {
    private var handoverDate: String? = null
    private var deadlineMonths = 0
    private var assetRooms: Map<String, String> = emptyMap()
    private var saveKey: String? = null
    private var saveBody: JsonObject? = null

    init {
        load()
    }

    fun retry() {
        load()
    }

    /** The form after the device was chosen: an empty room becomes the room of the device. */
    fun withAsset(
        form: DefectForm,
        assetId: String,
    ): DefectForm {
        val room = assetRooms[assetId]
        return if (assetId.isNotEmpty() && form.roomId.isEmpty() && room != null) {
            form.copy(assetId = assetId, roomId = room)
        } else {
            form.copy(assetId = assetId)
        }
    }

    /** The lines under the deadline choice. */
    fun deadlineHints(form: DefectForm): List<String> {
        val handover = handoverDate
        val lines = mutableListOf<String>()
        when (form.deadlineMode) {
            DEADLINE_MODE_AUTO ->
                if (handover != null) {
                    lines +=
                        tr(
                            "defect_deadline_auto_hint",
                            "date" to Dates.format(autoDeadline(handover, deadlineMonths)),
                            "handover" to Dates.format(handover),
                            "months" to deadlineMonths,
                        )
                }
            DEADLINE_MODE_NONE -> lines += tr("defect_deadline_none_hint")
        }
        lines +=
            if (handover ==
                null
            ) {
                tr("defect_deadline_no_handover")
            } else if (form.deadlineMode !=
                DEADLINE_MODE_NONE
            ) {
                tr("defect_deadline_reminder_hint")
            } else {
                ""
            }
        return lines.filter { it.isNotEmpty() }
    }

    /**
     * Where a platform writes a photo for the new defect (a path in the drafts folder, nothing written yet): the camera app's output file,
     * or the downscaled picture a picker gave. Hand the file to [adoptPhoto] once it is written, [discardPhoto] when it was not. Null when
     * photos are not offered or the device has no folder to keep them in.
     */
    fun draftPhotoPath(name: String): String? = if (current.photosEnabled) app.drafts.newPath(name) else null

    /**
     * Takes the draft file at [path] (written by a platform, see [draftPhotoPath]) as the next photo. A file the server would not take as an
     * attachment (type, size), a ninth too many, and photos that together would not fit on the device (with what already waits in the
     * outbox, `MAX_BLOB_BYTES`) are not added and say why in [DefectEditState.photoError]; the file is deleted then. A photo that is added
     * already is not added again, so a form that is restored calls this for every file it finds. Works before the form has loaded (a
     * camera result that arrives after the app was recreated).
     */
    fun adoptPhoto(path: String) {
        launch({ e -> update { it.copy(photoError = e.message) } }) {
            app.outbox.ensureLoaded()
            val size = app.drafts.sizeOf(path)
            if (size == null) {
                update { it.copy(photoError = tr("m_attach_cannot_read")) }
                return@launch
            }
            if (current.photos.any { it.path == path }) return@launch
            val name = app.drafts.nameOf(path)
            val type = fileMime(null, name)
            val held = current.photos.sumOf { it.size } + bytesHeld(app.outbox.state.value.items)
            val problem =
                when {
                    current.photos.size >= DEFECT_PHOTOS_MAX -> tr("m_defect_photos_max", "count" to DEFECT_PHOTOS_MAX)
                    else -> uploadProblem(name, type, size)
                } ?: if (held + size > app.outbox.blobCap) tr("m_defect_photos_total", "max" to formatBytes(app.outbox.blobCap)) else null
            if (problem != null) {
                app.drafts.delete(path)
                update { it.copy(photoError = problem) }
                return@launch
            }
            // two calls for one file may both pass the check above while one of them waits: the state is the judge
            update {
                if (it.photos.any { photo -> photo.path == path }) {
                    it
                } else {
                    it.copy(
                        photos =
                            it.photos + DefectPhoto(name, type, size, path),
                        photoError = null,
                    )
                }
            }
        }
    }

    /** A photo that was not written after all (the camera was cancelled): its draft path goes. */
    fun discardPhoto(path: String) {
        if (current.photos.none { it.path == path }) app.drafts.delete(path)
    }

    /** [adoptPhoto] for bytes a platform has in hand (and the tests): written to a draft file first. */
    fun addPhoto(
        name: String,
        mime: String,
        bytes: ByteArray,
    ) {
        if (!current.photosEnabled) return
        val path = app.drafts.write(withExtension(name, mime), bytes)
        if (path == null) {
            update { it.copy(photoError = tr("m_outbox_write_failed")) }
            return
        }
        adoptPhoto(path)
    }

    fun removePhoto(index: Int) {
        val photo = current.photos.getOrNull(index) ?: return
        app.drafts.delete(photo.path)
        update { it.copy(photos = it.photos.filterIndexed { n, _ -> n != index }, photoError = null) }
    }

    /** The form was cancelled: the draft files of its photos go. */
    fun discardPhotos() {
        current.photos.forEach { app.drafts.delete(it.path) }
        update { it.copy(photos = emptyList(), photoError = null) }
    }

    private fun withExtension(
        name: String,
        mime: String,
    ): String {
        val wanted = EXTENSIONS[mime.lowercase().substringBefore(';')] ?: return name
        return if (name.substringAfterLast('.', "").lowercase() in EXTENSIONS.values + "jpeg") name else "$name.$wanted"
    }

    fun save(form: DefectForm) {
        if (current.saving) return
        val errors = validate(form)
        if (errors.isNotEmpty()) {
            update { it.copy(fieldErrors = errors, error = null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        launch({ e -> update { it.copy(saving = false, error = if (e.fields.isEmpty()) e else null, fieldErrors = e.fields) } }) {
            val body = requestBody(form)
            if (id != null) {
                val saved = patchDefectRaw(app, id, body)
                app.changed("defects", "tasks")
                update { it.copy(saving = false, savedId = saved.id) }
            } else if (current.photos.isEmpty()) {
                when (val delivery = newDefectDelivery(app, body, form.title.trim(), newRequestKey())) {
                    is Delivery.Sent -> update { it.copy(saving = false, savedId = delivery.value.id) }
                    Delivery.Queued -> update { it.copy(saving = false, queued = true) }
                }
            } else {
                saveWithPhotos(body, form.title.trim())
            }
        }
    }

    /**
     * A new defect with photos goes through the outbox as one item: the defect is created, then every photo is sent to it (each under a key
     * of its own), also after a restart. The draft files are moved into the outbox's folder, not copied. A photo the server refuses leaves
     * the item in the outbox saying that the defect exists; the form then closes on the defect. When the outbox cannot keep it (no folder,
     * [MAX_BLOB_BYTES] of waiting files, 200 items) the defect and its photos are sent directly if the server answers.
     */
    private suspend fun saveWithPhotos(
        body: JsonObject,
        title: String,
    ) {
        val uploads = current.photos.map { OutboxUpload("defect", it.name, it.mime, sourcePath = it.path) }
        val key = if (saveBody == body) saveKey ?: newRequestKey() else newRequestKey()
        val request = newDefectRequest(body, title, uploads, key)
        when (val result = app.outbox.submit(request)) {
            is Submitted.Sent -> update { it.copy(saving = false, photos = emptyList(), savedId = result.id) }
            Submitted.Queued -> update { it.copy(saving = false, photos = emptyList(), queued = true) }
            is Submitted.Refused -> {
                val kept = app.outbox.itemOf(result.itemId)
                if (kept != null && kept.partial) {
                    // The defect exists; its photos are still in the outbox with the reason, under the defect.
                    update { it.copy(saving = false, photos = emptyList(), savedId = kept.createdId) }
                } else {
                    // Nothing was made: the form goes on with its photos (they are given back), the person corrects it and saves again.
                    app.outbox.discard(result.itemId, giveBack = uploads.map { it.sourcePath })
                    throw result.error
                }
            }
            Submitted.NotKept -> sendDirectly(body, key, UiError(tr("m_outbox_write_failed"), "outbox_write_failed"))
            Submitted.Full -> sendDirectly(body, key, UiError(tr("m_outbox_full"), "outbox_full"))
            Submitted.FullBytes -> sendDirectly(body, key, UiError(tr("m_outbox_full_bytes"), "outbox_full"))
        }
    }

    /**
     * What [saveWithPhotos] does when the device cannot keep the item: the server is asked; with no answer the form says why nothing was
     * kept ([unkept]). The defect is created under [key], then each photo under `<key>:f<n>`: a photo that fails leaves the defect made, and
     * saving again repeats the same calls, so nothing is made twice.
     */
    private suspend fun sendDirectly(
        body: JsonObject,
        key: String,
        unkept: UiError,
    ) {
        saveKey = key
        saveBody = body
        val created =
            try {
                createDefectRaw(app, body, key)
            } catch (e: ApiException) {
                if (!e.isUnreachable) throw e
                update { it.copy(saving = false, error = unkept) }
                return
            }
        app.changed("defects", "tasks")
        current.photos.forEachIndexed { n, photo ->
            val bytes = OfflineFiles.bytes(Path(photo.path))
            if (bytes == null) {
                update { it.copy(saving = false, error = UiError(tr("m_attach_cannot_read"), "photo_missing")) }
                return
            }
            uploadAttachment(app, "defect", created.id, photo.name, photo.mime, bytes, idempotencyKey = "$key:f$n")
        }
        current.photos.forEach { app.drafts.delete(it.path) }
        saveKey = null
        saveBody = null
        app.changed("defects", "tasks")
        update { it.copy(saving = false, photos = emptyList(), savedId = created.id) }
    }

    private fun validate(form: DefectForm): Map<String, String> {
        val errors = mutableMapOf<String, String>()
        if (form.title.isBlank()) errors["title"] = tr("m_field_required")
        when {
            !Dates.isValid(form.discoveredOn) -> errors["discoveredOn"] = tr("m_field_required")
            form.discoveredOn > current.today -> errors["discoveredOn"] = tr("defect_dialog_future")
        }
        if (form.deadlineMode == DEADLINE_MODE_MANUAL && !Dates.isValid(form.deadlineDate)) errors["deadlineDate"] = tr("m_field_required")
        return errors
    }

    private fun requestBody(form: DefectForm): JsonObject {
        val fields =
            mutableMapOf(
                "title" to JsonPrimitive(form.title.trim()),
                "descriptionMd" to JsonPrimitive(form.details),
                "severity" to JsonPrimitive(form.severity),
                "roomId" to nullable(form.roomId),
                "assetId" to nullable(form.assetId),
                "locationDetail" to nullable(form.locationDetail.trim()),
                "discoveredOn" to JsonPrimitive(form.discoveredOn),
                "responsibleContactId" to nullable(form.contactId),
            )
        when (form.deadlineMode) {
            DEADLINE_MODE_AUTO -> if (id != null) fields["deadlineSource"] = JsonPrimitive("handover")
            DEADLINE_MODE_MANUAL -> fields["deadlineDate"] = JsonPrimitive(form.deadlineDate)
            else -> fields["deadlineDate"] = JsonNull
        }
        return JsonObject(fields)
    }

    private fun nullable(value: String) = if (value.isEmpty()) JsonNull else JsonPrimitive(value)

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val reads = app.reads()
            val data =
                coroutineScope {
                    val r = async { reads.rooms(app) }
                    val a = async { reads.assets(app) }
                    val k = async { reads.read(ContactKeys.ALL) { fetchAllContacts(app) } }
                    val h = async { reads.read(HouseholdKeys.HOUSEHOLD) { app.api.household.householdGet() } }
                    // Editing needs the server: the defect is read from it, a failure is the screen's error.
                    val d = id?.let { wanted -> async { app.api.defects.defectsGet(wanted) } }
                    Loaded(r.await(), a.await(), k.await(), h.await(), d?.await())
                }
            app.household.get()
            val today = app.household.today()
            handoverDate = data.household.handoverDate
            deadlineMonths =
                data.household.settings.defectDeadlineMonths
                    .toInt()
            val defect = data.defect
            val keep = defect?.assetId
            val assets: List<Asset> = data.assets.filter { it.archivedAt == null || it.id == keep }
            assetRooms = assets.mapNotNull { a -> a.roomId?.let { a.id to it } }.toMap()
            // Photos wait on the device (a draft file now, the outbox after Save): without a folder for both they are not offered.
            val photosEnabled = id == null && app.household.supports(FEATURE_IDEMPOTENCY) && app.drafts.available && app.outbox.canKeep
            val none = { key: String -> DefectChoice("", tr(key)) }
            val modes =
                listOfNotNull(
                    if (handoverDate != null) DefectChoice(DEADLINE_MODE_AUTO, tr("defect_deadline_auto")) else null,
                    DefectChoice(DEADLINE_MODE_MANUAL, tr("defect_deadline_manual")),
                    DefectChoice(DEADLINE_MODE_NONE, tr("defect_deadline_none_option")),
                )
            update {
                it.copy(
                    loading = false,
                    initial = initialForm(defect, today),
                    number = defect?.number ?: 0,
                    today = today,
                    rooms =
                        listOf(none("defect_no_room")) +
                            data.rooms.sortedWith(compareBy({ r -> r.sortOrder }, { r -> r.name.lowercase() })).map { r ->
                                DefectChoice(r.id, r.name)
                            },
                    assets =
                        listOf(none("defect_no_asset")) +
                            assets.map { a -> DefectChoice(a.id, if (a.roomName != null) "${a.name} (${a.roomName})" else a.name) },
                    contacts =
                        listOf(none("defect_no_contact")) +
                            data.contacts.map { c ->
                                DefectChoice(c.id, if (!c.company.isNullOrBlank()) "${c.name} (${c.company})" else c.name)
                            },
                    severities = defectSeverityChoices(),
                    deadlineModes = modes,
                    noContacts = data.contacts.isEmpty(),
                    handoverDate = handoverDate,
                    deadlineMonths = deadlineMonths,
                    offlineText = reads.hint(),
                    photosEnabled = photosEnabled,
                )
            }
        }
    }

    private fun initialForm(
        defect: DefectDetail?,
        today: String,
    ): DefectForm {
        val handover = handoverDate
        if (defect == null) {
            return DefectForm(
                discoveredOn = today,
                assetId = assetId.orEmpty(),
                roomId = roomId.orEmpty(),
                deadlineMode = if (handover != null) DEADLINE_MODE_AUTO else DEADLINE_MODE_NONE,
            )
        }
        val mode =
            when {
                defect.deadlineSource == "handover" && handover != null -> DEADLINE_MODE_AUTO
                defect.deadlineDate != null -> DEADLINE_MODE_MANUAL
                else -> DEADLINE_MODE_NONE
            }
        return DefectForm(
            title = defect.title,
            details = defect.descriptionMd,
            severity = defect.severity,
            roomId = defect.roomId.orEmpty(),
            assetId = defect.assetId.orEmpty(),
            locationDetail = defect.locationDetail.orEmpty(),
            discoveredOn = defect.discoveredOn,
            contactId = defect.responsibleContactId.orEmpty(),
            deadlineMode = mode,
            deadlineDate = defect.deadlineDate.orEmpty(),
        )
    }

    private class Loaded(
        val rooms: List<ch.orellbuehler.hauswart.api.generated.Room>,
        val assets: List<Asset>,
        val contacts: List<ch.orellbuehler.hauswart.api.generated.Contact>,
        val household: ch.orellbuehler.hauswart.api.generated.Household,
        val defect: DefectDetail?,
    )
}

private val EXTENSIONS = mapOf("image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp")

/** The deadline the household's handover date gives: that date plus [months] months. */
fun autoDeadline(
    handover: String,
    months: Int,
): String = Dates.parse(handover)?.plus(DatePeriod(months = months))?.toString() ?: handover
