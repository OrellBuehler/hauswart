package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.FEATURE_ASSET_BARCODE
import ch.orellbuehler.hauswart.FEATURE_COST_FORECAST
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.AssetsCreateRequest
import ch.orellbuehler.hauswart.api.generated.AssetsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.api.generated.RoomsCreateRequest
import ch.orellbuehler.hauswart.api.generated.RoomsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.TasksCreateRequest
import ch.orellbuehler.hauswart.api.generated.Trigger
import ch.orellbuehler.hauswart.api.generated.TriggerIntervalSeasonsItem
import ch.orellbuehler.hauswart.api.generated.Warranty
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.forecast.lifeYearsError
import ch.orellbuehler.hauswart.feature.forecast.lifeYearsHint
import ch.orellbuehler.hauswart.feature.forecast.parsePrice
import ch.orellbuehler.hauswart.feature.forecast.priceText
import ch.orellbuehler.hauswart.feature.garage.vehicleChoices
import ch.orellbuehler.hauswart.feature.garage.vehicleKindError
import ch.orellbuehler.hauswart.feature.outbox.hintsFor
import ch.orellbuehler.hauswart.feature.tasks.parseWhole
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.newRequestKey
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

data class WarrantyRow(
    val assetId: String,
    val name: String,
    /** Room, manufacturer and model. */
    val subtitle: String,
    val info: WarrantyInfo,
    /** "Garantie bis 24.11.2026, verlängert bis 24.11.2027"; null when the warranty was not extended. */
    val extendedText: String?,
)

data class WarrantyChip(
    /** "" for all, else valid | expiring | expired. */
    val value: String,
    val label: String,
    val count: Int,
)

data class WarrantiesState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val status: String = "",
    val chips: List<WarrantyChip> = emptyList(),
    val rows: List<WarrantyRow> = emptyList(),
    val total: Int = 0,
    /** "Offline. Stand: ..." while the list is the copy on the device, else null. */
    val offlineText: String? = null,
)

/** Warranties that need attention first (soonest end first), then valid ones, then expired ones (latest first). */
fun sortWarranties(warranties: List<Warranty>): List<Warranty> =
    warranties.sortedWith(
        Comparator { a, b ->
            val byStatus = warrantyOrder(a.status) - warrantyOrder(b.status)
            when {
                byStatus != 0 -> byStatus
                a.status == "expired" && a.effectiveUntil != b.effectiveUntil -> b.effectiveUntil.compareTo(a.effectiveUntil)
                a.status != "expired" && a.effectiveUntil != b.effectiveUntil -> a.effectiveUntil.compareTo(b.effectiveUntil)
                else -> a.assetName.lowercase().compareTo(b.assetName.lowercase())
            }
        },
    )

private fun warrantyOrder(status: String): Int =
    when (status) {
        "expiring" -> 0
        "valid" -> 1
        else -> 2
    }

class WarrantiesStore(
    private val app: HauswartApp,
) : Store<WarrantiesState>(WarrantiesState()) {
    private var all: List<Warranty> = emptyList()

    init {
        onChange(app, "assets") { load() }
        load()
    }

    fun refresh() {
        load()
    }

    fun select(status: String) {
        update { it.copy(status = status) }
        show()
    }

    private fun load() {
        update { it.copy(loading = all.isEmpty(), error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val reads = app.reads()
            all = sortWarranties(reads.read(InventoryKeys.WARRANTIES) { fetchAllWarranties(app) })
            show()
            update { it.copy(loading = false, offlineText = reads.hint()) }
        }
    }

    private fun show() {
        val status = current.status
        val shown = if (status.isEmpty()) all else all.filter { it.status == status }
        val statuses = listOf("valid", "expiring", "expired")
        update {
            it.copy(
                total = all.size,
                chips =
                    listOf(WarrantyChip("", tr("warranties_filter_all"), all.size)) +
                        statuses.map { s -> WarrantyChip(s, tr("warranty_filter_$s"), all.count { w -> w.status == s }) },
                rows =
                    shown.map { w ->
                        val extended =
                            w.warrantyUntil != null && w.warrantyExtendedUntil != null && w.warrantyExtendedUntil > w.warrantyUntil
                        WarrantyRow(
                            assetId = w.assetId,
                            name = w.assetName,
                            subtitle =
                                listOfNotNull(w.roomName, w.manufacturer, w.model)
                                    .filter { s ->
                                        s.isNotBlank()
                                    }.joinToString(" · "),
                            info = warrantyInfoOf(w),
                            extendedText =
                                if (extended) {
                                    tr(
                                        "asset_warranty_detail",
                                        "until" to Dates.format(w.warrantyUntil),
                                        "extended" to Dates.format(w.effectiveUntil),
                                    )
                                } else {
                                    null
                                },
                        )
                    },
            )
        }
    }
}

/** What the room form holds. [icon] is a name of [ROOM_ICON_NAMES]; empty for none. */
data class RoomForm(
    val name: String = "",
    val icon: String = "",
    val notes: String = "",
)

data class RoomEditState(
    val isNew: Boolean,
    val loading: Boolean,
    val loadError: UiError? = null,
    val initial: RoomForm? = null,
    val iconOptions: List<RoomIconOption> = roomIconOptions(),
    val saving: Boolean = false,
    val error: UiError? = null,
    val fieldErrors: Map<String, String> = emptyMap(),
    val savedId: String? = null,
    /** A new room was kept on the device (no server): the screen says so; the room shows as waiting above the list. */
    val queued: Boolean = false,
)

/** Creates a room ([id] null; it goes to the end of the list) or edits one. */
class RoomEditStore(
    private val app: HauswartApp,
    private val id: String?,
) : Store<RoomEditState>(RoomEditState(isNew = id == null, loading = id != null, initial = if (id == null) RoomForm() else null)) {
    init {
        if (id != null) load(id)
    }

    fun retry() {
        if (id != null) load(id)
    }

    fun save(form: RoomForm) {
        if (current.saving) return
        if (form.name.isBlank()) {
            update { it.copy(fieldErrors = mapOf("name" to tr("m_field_required")), error = null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        launch({ e ->
            val taken = if (e.code == "conflict") e.copy(message = tr("rooms_error_name_taken")) else e
            update { it.copy(saving = false, error = if (e.fields.isEmpty()) taken else null, fieldErrors = e.fields) }
        }) {
            val icon = form.icon.ifEmpty { null }
            val notes = form.notes.trim().ifEmpty { null }
            if (id == null) {
                // no sortOrder: the server puts the room at the end, also when several wait for it (a value worked out here would be the same for all)
                when (val delivery = newRoomDelivery(app, RoomsCreateRequest(name = form.name.trim(), icon = icon, notes = notes))) {
                    is Delivery.Sent -> update { it.copy(saving = false, savedId = delivery.value.id) }
                    Delivery.Queued -> update { it.copy(saving = false, queued = true) }
                }
                return@launch
            }
            val saved =
                app.api.rooms.roomsUpdate(
                    id,
                    RoomsUpdateRequest(name = form.name.trim(), icon = Patch.of(icon), notes = Patch.of(notes)),
                )
            update { it.copy(saving = false, savedId = saved.id) }
            app.changed("rooms")
        }
    }

    private fun load(roomId: String) {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val room: Room = app.api.rooms.roomsGet(roomId)
            update { it.copy(loading = false, initial = RoomForm(room.name, room.icon ?: "", room.notes ?: "")) }
        }
    }
}

data class AssetFact(
    val label: String,
    val value: String,
)

/** An asset as the detail screen shows it. */
data class AssetView(
    val id: String,
    val name: String,
    val kind: String,
    val kindLabel: String,
    val isPlant: Boolean,
    val isVehicle: Boolean,
    val plate: String?,
    val roomId: String?,
    val roomName: String?,
    /** The vehicle an accessory belongs to; null for everything else and for a server from before the link. */
    val parentId: String?,
    val parentName: String?,
    val archived: Boolean,
    /** Null for plants and without a date. */
    val warranty: WarrantyInfo?,
    val warrantyFromDocument: Boolean,
    /** "Garantie bis …, verlängert bis …" when both dates are set. */
    val warrantyDetail: String?,
    val facts: List<AssetFact>,
    val showOnEmergency: Boolean,
    val notes: String?,
) {
    /** False when the facts card would be empty. */
    val hasFacts: Boolean get() = warranty != null || facts.isNotEmpty() || showOnEmergency || notes != null
}

fun assetView(
    asset: Asset,
    today: String,
): AssetView {
    fun fact(
        label: String,
        value: String?,
    ) = value?.takeIf { it.isNotBlank() }?.let { AssetFact(label, it) }
    return AssetView(
        id = asset.id,
        name = asset.name,
        kind = asset.kind,
        kindLabel = assetKindLabel(asset.kind),
        isPlant = asset.kind == "plant",
        isVehicle = asset.kind == "vehicle",
        plate = asset.vehicle?.plate?.takeIf { it.isNotBlank() },
        roomId = asset.roomId,
        roomName = asset.roomName,
        parentId = asset.parentAssetId,
        parentName = asset.parentAssetName,
        archived = asset.archivedAt != null,
        warranty = if (asset.kind == "plant") null else warrantyInfoOf(asset, today).takeIf { it.until != null },
        warrantyFromDocument = asset.warrantySource == "document" && (asset.warrantyUntil != null || asset.warrantyExtendedUntil != null),
        warrantyDetail =
            if (asset.warrantyUntil != null && asset.warrantyExtendedUntil != null) {
                tr(
                    "asset_warranty_detail",
                    "until" to Dates.format(asset.warrantyUntil),
                    "extended" to Dates.format(asset.warrantyExtendedUntil),
                )
            } else {
                null
            },
        facts =
            listOfNotNull(
                fact(tr("asset_category"), asset.category),
                fact(tr("asset_manufacturer"), asset.manufacturer),
                fact(tr("asset_model"), asset.model),
                fact(tr("asset_serial"), asset.serialNumber),
                fact(tr("asset_barcode"), asset.barcode),
                fact(tr("asset_species"), asset.species),
                fact(tr("asset_light"), asset.light),
                fact(tr("asset_water_notes"), asset.waterNotes),
                fact(tr("asset_purchase_date"), asset.purchaseDate?.let { Dates.format(it) }),
                fact(tr("asset_installed_date"), asset.installedDate?.let { Dates.format(it) }),
                fact(tr("asset_expected_life_label"), asset.expectedLifeYears?.let { tr("asset_expected_life_years", "count" to it) }),
                fact(
                    tr("asset_replacement_cost_label"),
                    asset.replacementCostMinor?.let { Money.format(it, asset.replacementCostCurrency ?: "") },
                ),
            ),
        showOnEmergency = asset.showOnEmergency,
        notes = asset.notes?.takeIf { it.isNotBlank() },
    )
}

data class AssetDetailState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val asset: AssetView? = null,
    val tasks: List<TaskLine> = emptyList(),
    val busy: Boolean = false,
    val actionError: UiError? = null,
    val notice: InventoryNotice? = null,
    /** True once the asset is gone: the screen closes. */
    val deleted: Boolean = false,
    /** "Offline. Stand: ..." while the screen is the copy on the device, else null. */
    val offlineText: String? = null,
    /** "Wartet auf den Versand" while a service entry, note, fill or reading of the asset waits in the outbox. */
    val waitingText: String? = null,
    /** An entry of the asset was refused by the server and is still in the outbox (with the reason). */
    val refusedText: String? = null,
)

class AssetDetailStore(
    private val app: HauswartApp,
    private val id: String,
) : Store<AssetDetailState>(AssetDetailState()) {
    init {
        // a vehicle is shown by the car screen, which loads for itself: this store stays as it is
        onChange(app, "assets", "tasks") { if (!current.deleted && current.asset?.isVehicle != true) load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect {
                val (waiting, refused) = hintsFor(app, "assets/$id")
                update { s -> s.copy(waitingText = waiting, refusedText = refused) }
            }
        }
    }

    fun refresh() {
        load()
    }

    fun toggleArchive() {
        val asset = current.asset ?: return
        if (current.busy) return
        val archive = !asset.archived
        update { it.copy(busy = true, actionError = null) }
        launch({ e -> update { it.copy(busy = false, actionError = e) } }) {
            app.api.assets.assetsUpdate(id, AssetsUpdateRequest(archived = archive))
            update {
                it.copy(
                    busy = false,
                    notice = InventoryNotice(tr(if (archive) "asset_archived_toast" else "asset_restored_toast", "name" to asset.name)),
                )
            }
            app.changed("assets")
        }
    }

    fun delete() {
        val asset = current.asset ?: return
        if (current.busy) return
        update { it.copy(busy = true, actionError = null) }
        launch({ e -> update { it.copy(busy = false, actionError = e) } }) {
            app.api.assets.assetsDelete(id)
            update { it.copy(busy = false, deleted = true, notice = InventoryNotice(tr("asset_deleted_toast", "name" to asset.name))) }
            app.changed("assets")
        }
    }

    fun dismissNotice() {
        update { it.copy(notice = null) }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    private fun load() {
        update { it.copy(loading = it.asset == null, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            app.household.get()
            val today = app.household.today()
            val reads = app.reads()
            val (asset, tasks) =
                coroutineScope {
                    val a = async { reads.asset(app, id) }
                    val t = async { reads.tasks(app, assetId = id) }
                    val loaded = a.await()
                    if (loaded.kind == "vehicle") {
                        t.cancel()
                        loaded to emptyList()
                    } else {
                        loaded to t.await()
                    }
                }
            update {
                it.copy(
                    loading = false,
                    asset = assetView(asset, today),
                    tasks = sortTasks(tasks).map(::taskLine),
                    offlineText = reads.hint(),
                )
            }
        }
    }
}

/** Every field of the asset form as typed; dates are `YYYY-MM-DD` or empty, [roomId] is empty for none. */
data class AssetForm(
    val kind: String = "device",
    val name: String = "",
    val roomId: String = "",
    /** The vehicle the asset belongs to; empty for none. Ignored for a vehicle. */
    val parentAssetId: String = "",
    val category: String = "",
    val manufacturer: String = "",
    val model: String = "",
    val serialNumber: String = "",
    val barcode: String = "",
    val purchaseDate: String = "",
    val installedDate: String = "",
    val warrantyUntil: String = "",
    val warrantyExtendedUntil: String = "",
    /** For the cost forecast: the years it is expected to last and what a new one costs. */
    val expectedLifeYears: String = "",
    val replacementCost: String = "",
    val showOnEmergency: Boolean = false,
    val notes: String = "",
    val species: String = "",
    val light: String = "",
    val waterNotes: String = "",
    /** A new plant: also create the watering task. */
    val makePlan: Boolean = true,
    val everyDays: String = "7",
    val seasonal: Boolean = false,
    val summerEveryDays: String = "3",
)

data class AssetEditState(
    val isNew: Boolean,
    val loading: Boolean,
    /** A new plant or vehicle: the entry point says what the asset is, so the form does not ask for its kind. */
    val kindFixed: Boolean = false,
    val loadError: UiError? = null,
    val initial: AssetForm? = null,
    val kindOptions: List<InventoryChoice> = ASSET_KINDS.map { InventoryChoice(it, assetKindLabel(it)) },
    /** The first choice (empty value) is "no room". */
    val roomOptions: List<InventoryChoice> = emptyList(),
    /** "None" (empty value) and the cars the asset may belong to; only the "none" choice means the household has no car. */
    val parentOptions: List<InventoryChoice> = emptyList(),
    /** The list of cars could not be read: the picker is not offered. */
    val parentUnavailable: Boolean = false,
    /** The car the asset belongs to when the form was opened (edit) or started with (new); for the hint under the picker. */
    val parentName: String? = null,
    /** The server knows the barcode of an asset: an older one refuses it, so the field is not offered and nothing is sent. */
    val barcodeSupported: Boolean = false,
    /** The server knows the expected life and the price of a new one (never asked for a plant). */
    val forecastSupported: Boolean = false,
    /** Behind the price. */
    val priceCurrency: String = "",
    val lifeYearsHint: String = "",
    val saving: Boolean = false,
    val error: UiError? = null,
    val fieldErrors: Map<String, String> = emptyMap(),
    val savedId: String? = null,
    /** A new accessory was saved and still belongs to the car the form started with: the screen goes back to the car. */
    val returnToVehicle: Boolean = false,
    /** A new device or plant was kept on the device (no server): the screen says so; it shows as waiting above the list. */
    val queued: Boolean = false,
    /**
     * A new plant with a watering plan got no answer (or none was to be expected: the server is known to be unreachable): the screen says
     * that the plan needs a connection and offers [AssetEditStore.saveWithoutPlan], which keeps the plant alone on the device; the plan is
     * then added from the plant's screen. Nothing was kept before.
     */
    val planNeedsConnection: Boolean = false,
) {
    /** The household has a car, or the asset is linked to one: the picker is worth showing (not for a vehicle). */
    val canChooseParent: Boolean get() = parentOptions.size > 1
}

private const val MAX_INTERVAL_DAYS = 3650L

/** Creates an asset ([id] null, with [kind], [roomId] and [parentId], the car it belongs to, as the start) or edits one. */
class AssetEditStore(
    private val app: HauswartApp,
    private val id: String?,
    private val kind: String = "device",
    private val roomId: String? = null,
    private val parentId: String? = null,
) : Store<AssetEditState>(
        AssetEditState(
            isNew = id == null,
            loading = true,
            kindFixed = id == null && (kind == "plant" || kind == "vehicle"),
        ),
    ) {
    private var created: Asset? = null

    /** The key and body of the last create that was sent for a plant with a plan: the plant kept alone afterwards is that same request. */
    private var attempt: Pair<String, AssetsCreateRequest>? = null

    init {
        load()
    }

    /** The plant is saved without its watering plan: kept on the device when there is no connection (the plan is made later, on the plant's screen). */
    fun saveWithoutPlan(form: AssetForm) {
        update { it.copy(planNeedsConnection = false) }
        save(form.copy(makePlan = false))
    }

    fun retry() {
        load()
    }

    fun save(form: AssetForm) {
        if (current.saving) return
        val errors = mutableMapOf<String, String>()
        if (form.name.isBlank()) errors["name"] = tr("m_field_required")
        val planned = id == null && created == null && form.kind == "plant" && form.makePlan
        val every = form.everyDays.trim().toLongOrNull()
        val summer = form.summerEveryDays.trim().toLongOrNull()
        if (planned) {
            if (!validInterval(every)) errors["everyDays"] = tr("asset_form_interval_invalid")
            if (form.seasonal && !validInterval(summer)) errors["summerEveryDays"] = tr("asset_form_interval_invalid")
        }
        for ((field, value) in listOf(
            "purchaseDate" to form.purchaseDate,
            "installedDate" to form.installedDate,
            "warrantyUntil" to form.warrantyUntil,
            "warrantyExtendedUntil" to form.warrantyExtendedUntil,
        )) {
            if (value.isNotEmpty() && !Dates.isValid(value)) errors[field] = tr("field_invalid_date")
        }
        if (asksValues(form)) {
            lifeYearsError(form.expectedLifeYears)?.let { errors["expectedLifeYears"] = it }
            parsePrice(form.replacementCost, current.priceCurrency).error?.let { errors["replacementCostMinor"] = it }
        }
        if (errors.isNotEmpty()) {
            update { it.copy(fieldErrors = errors, error = null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap(), planNeedsConnection = false) }
        launch({ e ->
            val taken = if (e.code == "conflict") e.copy(message = tr("asset_error_name_taken")) else e
            val fields = e.fields.mapValues { (field, message) -> fieldMessage(field, message) }
            update { it.copy(saving = false, error = if (fields.isEmpty()) taken else null, fieldErrors = fields) }
        }) {
            val existing = id?.let { app.api.assets.assetsGet(it) } ?: created
            // what the link was when the form started; an asset this form created itself has the link it was created with
            val startedWith =
                if (existing != null &&
                    id == null
                ) {
                    existing.parentAssetId.orEmpty()
                } else {
                    current.initial?.parentAssetId.orEmpty()
                }
            // a device or a plant without a watering plan is kept on the device without a server; a vehicle and a plan need the new id
            val queueable = existing == null && form.kind != "vehicle" && !planned
            val saved =
                if (existing != null) {
                    updateAsset(existing, form, startedWith)
                } else if (queueable) {
                    val body = createRequest(form)
                    val key = attempt?.takeIf { it.second == body }?.first
                    when (val delivery = newAssetDelivery(app, body, key)) {
                        is Delivery.Sent -> delivery.value
                        Delivery.Queued -> {
                            update { it.copy(saving = false, queued = true) }
                            return@launch
                        }
                    }
                } else {
                    createWithFollowUp(form, planned) ?: return@launch
                }
            created = saved
            if (planned && every != null) {
                try {
                    app.api.tasks.tasksCreate(planRequest(saved, form, every, summer))
                } catch (e: kotlin.coroutines.cancellation.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    app.changed("assets")
                    val reason =
                        ch.orellbuehler.hauswart.core
                            .uiErrorOf(e)
                            .message
                    update { it.copy(saving = false, error = UiError(tr("asset_form_plan_failed", "error" to reason), "plan_failed")) }
                    return@launch
                }
                app.changed("tasks")
            }
            if (!queueable) app.changed("assets")
            val wantedParent = if (form.kind == "vehicle") "" else form.parentAssetId
            val linkSent = wantedParent.isNotEmpty() && (existing == null || wantedParent != startedWith)
            if (linkSent && saved.parentAssetId != wantedParent) {
                // a server from before accessories ignores the field: the asset is saved, the link is not
                update { it.copy(saving = false, error = UiError(tr("m_garage_accessories_unsupported"), "unsupported")) }
                return@launch
            }
            update {
                it.copy(
                    saving = false,
                    savedId = saved.id,
                    returnToVehicle = id == null && parentId != null && saved.parentAssetId == parentId,
                )
            }
        }
    }

    private fun fieldMessage(
        field: String,
        message: String,
    ): String =
        when (field) {
            "parentAssetId" -> tr("asset_error_parent")
            "kind" -> vehicleKindError(message)
            else -> message
        }

    private fun validInterval(value: Long?): Boolean = value != null && value in 1..MAX_INTERVAL_DAYS

    /**
     * A create that a second request follows (a plant's plan) or that cannot be kept for later (a vehicle) needs the server: when it gets
     * no answer, or the server is known to be out of reach, the screen says what is needed instead of the generic failure, and nothing is
     * queued (half a create is never kept). Null then; the saving state is reset.
     */
    private suspend fun createWithFollowUp(
        form: AssetForm,
        planned: Boolean,
    ): Asset? {
        val body = createRequest(form)
        val key = attempt?.takeIf { it.second == body }?.first ?: newRequestKey()
        attempt = key to body
        if (!app.connection.unreachable) {
            try {
                return createAssetNow(app, body, key)
            } catch (e: ApiException) {
                if (!e.isUnreachable) throw e
            }
        }
        update {
            if (planned) {
                it.copy(saving = false, planNeedsConnection = true)
            } else {
                it.copy(saving = false, error = UiError(tr("m_asset_vehicle_needs_connection"), "needs_connection"))
            }
        }
        return null
    }

    private fun asksValues(form: AssetForm): Boolean = current.forecastSupported && form.kind != "plant"

    private fun lifeOf(form: AssetForm): Long? = if (asksValues(form)) parseWhole(form.expectedLifeYears) else null

    private fun priceOf(form: AssetForm): Long? =
        if (asksValues(form)) parsePrice(form.replacementCost, current.priceCurrency).minor else null

    private fun createRequest(form: AssetForm): AssetsCreateRequest =
        AssetsCreateRequest(
            kind = form.kind,
            name = form.name.trim(),
            roomId = form.roomId.ifEmpty { null },
            parentAssetId = if (form.kind == "vehicle") null else form.parentAssetId.ifEmpty { null },
            category = form.category.clean(),
            manufacturer = form.manufacturer.clean(),
            model = form.model.clean(),
            serialNumber = form.serialNumber.clean(),
            barcode = if (current.barcodeSupported) form.barcode.clean() else null,
            purchaseDate = form.purchaseDate.ifEmpty { null },
            installedDate = form.installedDate.ifEmpty { null },
            expectedLifeYears = lifeOf(form),
            replacementCostMinor = priceOf(form),
            replacementCostCurrency = current.priceCurrency.takeIf { priceOf(form) != null },
            warrantyUntil = form.warrantyUntil.ifEmpty { null },
            warrantyExtendedUntil = form.warrantyExtendedUntil.ifEmpty { null },
            showOnEmergency = form.showOnEmergency,
            notes = form.notes.clean(),
            species = form.species.clean(),
            light = form.light.clean(),
            waterNotes = form.waterNotes.clean(),
        )

    /**
     * Sent only when the link differs from [startedWith], the link the form was opened with (not what the server holds now:
     * an untouched form must not revert a change made elsewhere meanwhile); a vehicle has none, so turning a linked asset
     * into one clears it in the same request.
     */
    private fun parentPatch(
        startedWith: String,
        form: AssetForm,
    ): Patch<String> {
        val wanted = if (form.kind == "vehicle") null else form.parentAssetId.ifEmpty { null }
        return if (wanted == startedWith.ifEmpty { null }) Patch.Keep else Patch.of(wanted)
    }

    private suspend fun updateAsset(
        existing: Asset,
        form: AssetForm,
        startedWith: String,
    ): Asset =
        app.api.assets.assetsUpdate(
            existing.id,
            AssetsUpdateRequest(
                kind = form.kind,
                name = form.name.trim(),
                roomId = Patch.of(form.roomId.ifEmpty { null }),
                parentAssetId = parentPatch(startedWith, form),
                category = Patch.of(form.category.clean()),
                manufacturer = Patch.of(form.manufacturer.clean()),
                model = Patch.of(form.model.clean()),
                serialNumber = Patch.of(form.serialNumber.clean()),
                barcode = if (current.barcodeSupported) Patch.of(form.barcode.clean()) else Patch.Keep,
                purchaseDate = Patch.of(form.purchaseDate.ifEmpty { null }),
                installedDate = Patch.of(form.installedDate.ifEmpty { null }),
                expectedLifeYears = if (asksValues(form)) Patch.of(lifeOf(form)) else Patch.Keep,
                replacementCostMinor = if (asksValues(form)) Patch.of(priceOf(form)) else Patch.Keep,
                replacementCostCurrency =
                    if (asksValues(form)) Patch.of(current.priceCurrency.takeIf { priceOf(form) != null }) else Patch.Keep,
                warrantyUntil = Patch.of(form.warrantyUntil.ifEmpty { null }),
                warrantyExtendedUntil = Patch.of(form.warrantyExtendedUntil.ifEmpty { null }),
                showOnEmergency = form.showOnEmergency,
                notes = Patch.of(form.notes.clean()),
                species = Patch.of(form.species.clean()),
                light = Patch.of(form.light.clean()),
                waterNotes = Patch.of(form.waterNotes.clean()),
            ),
        )

    private fun planRequest(
        asset: Asset,
        form: AssetForm,
        every: Long,
        summer: Long?,
    ): TasksCreateRequest =
        TasksCreateRequest(
            title = tr("asset_form_plan_task_title", "name" to asset.name),
            category = "plant",
            assetId = asset.id,
            trigger =
                Trigger.Interval(
                    every = every,
                    unit = "day",
                    anchor = "completion",
                    startDate = app.household.today(),
                    seasons =
                        if (form.seasonal && summer != null) {
                            listOf(TriggerIntervalSeasonsItem(fromMonth = 4, toMonth = 9, every = summer, unit = "day"))
                        } else {
                            null
                        },
                ),
        )

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val reads = app.reads()
            val (rooms, asset, cars) =
                coroutineScope {
                    val r = async { reads.rooms(app) }
                    val a = async { id?.let { app.api.assets.assetsGet(it) } }
                    val v = async { loadCars(reads) }
                    Triple(r.await(), a.await(), v.await())
                }
            app.household.get()
            val barcodeSupported = app.household.supports(FEATURE_ASSET_BARCODE)
            val forecastSupported = app.household.supports(FEATURE_COST_FORECAST)
            val priceCurrency = asset?.replacementCostCurrency ?: app.household.currency
            // a new accessory starts with its car whatever the list says: an archived car or a list that failed still counts
            val startParent = if (asset == null) parentId else asset.parentAssetId
            val startName =
                if (asset != null) {
                    asset.parentAssetName
                } else if (parentId != null && cars?.any { it.id == parentId } != true) {
                    loadCarName(parentId)
                } else {
                    null
                }
            val choices = vehicleChoices(cars ?: emptyList(), startParent, startName, exceptId = id)
            val form =
                if (asset == null) {
                    AssetForm(
                        kind = if (kind in ASSET_KINDS) kind else "device",
                        roomId = rooms.firstOrNull { it.id == roomId }?.id ?: "",
                        parentAssetId = startParent ?: "",
                    )
                } else {
                    AssetForm(
                        kind = asset.kind,
                        name = asset.name,
                        roomId = asset.roomId ?: "",
                        category = asset.category ?: "",
                        manufacturer = asset.manufacturer ?: "",
                        model = asset.model ?: "",
                        serialNumber = asset.serialNumber ?: "",
                        barcode = asset.barcode ?: "",
                        purchaseDate = asset.purchaseDate ?: "",
                        installedDate = asset.installedDate ?: "",
                        warrantyUntil = asset.warrantyUntil ?: "",
                        warrantyExtendedUntil = asset.warrantyExtendedUntil ?: "",
                        expectedLifeYears = asset.expectedLifeYears?.toString().orEmpty(),
                        replacementCost = priceText(asset.replacementCostMinor, priceCurrency),
                        showOnEmergency = asset.showOnEmergency,
                        notes = asset.notes ?: "",
                        species = asset.species ?: "",
                        light = asset.light ?: "",
                        waterNotes = asset.waterNotes ?: "",
                        parentAssetId = asset.parentAssetId ?: "",
                    )
                }
            update {
                it.copy(
                    loading = false,
                    initial = form,
                    roomOptions = listOf(InventoryChoice("", tr("asset_no_room"))) + rooms.map { r -> InventoryChoice(r.id, r.name) },
                    parentOptions =
                        if (cars == null && startParent == null) {
                            emptyList()
                        } else {
                            listOf(InventoryChoice("", tr("asset_parent_none"))) + choices.map { c -> InventoryChoice(c.first, c.second) }
                        },
                    parentUnavailable = cars == null,
                    parentName = choices.firstOrNull { c -> c.first == startParent }?.second,
                    barcodeSupported = barcodeSupported,
                    forecastSupported = forecastSupported,
                    priceCurrency = priceCurrency,
                    lifeYearsHint = lifeYearsHint(asset?.usualLifeYears),
                )
            }
        }
    }

    /** The name of the car a new accessory starts with, marked when archived; null when it cannot be read (the picker names it neutrally). */
    private suspend fun loadCarName(carId: String): String? =
        try {
            val car = app.api.assets.assetsGet(carId)
            if (car.archivedAt == null) car.name else tr("asset_parent_archived_option", "name" to car.name)
        } catch (e: kotlin.coroutines.cancellation.CancellationException) {
            throw e
        } catch (e: Exception) {
            null
        }

    /** Every car, archived ones too, for the picker; null when they cannot be read (the form still works without the picker). */
    private suspend fun loadCars(reads: OfflineReads): List<Asset>? =
        try {
            reads.assets(app, kind = "vehicle", includeArchived = true)
        } catch (e: kotlin.coroutines.cancellation.CancellationException) {
            throw e
        } catch (e: Exception) {
            null
        }
}

private fun String.clean(): String? = trim().ifEmpty { null }
