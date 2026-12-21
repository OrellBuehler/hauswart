package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.AssetsUpdateRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.inventory.InventoryNotice
import ch.orellbuehler.hauswart.feature.inventory.WarrantyInfo
import ch.orellbuehler.hauswart.feature.inventory.asset
import ch.orellbuehler.hauswart.feature.inventory.assets
import ch.orellbuehler.hauswart.feature.inventory.fetchAssets
import ch.orellbuehler.hauswart.feature.inventory.warrantyInfoOf
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/** One accessory of a car. [warranty] is null for a plant. */
data class AccessoryRow(
    val id: String,
    val kind: String,
    val name: String,
    /** Manufacturer and model. */
    val subtitle: String,
    /** "Gekauft am 21.11.2026"; null without a date. */
    val purchased: String?,
    val archived: Boolean,
    val warranty: WarrantyInfo?,
)

/** An asset the "link existing" picker offers. [moveHint] is set when it belongs to another car: choosing it moves it. */
data class LinkCandidate(
    val id: String,
    val kind: String,
    val name: String,
    val detail: String,
    val moveHint: String?,
)

data class AccessoriesState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val carName: String = "",
    val rows: List<AccessoryRow> = emptyList(),
    /** Every accessory of the car, archived ones included. */
    val total: Int = 0,
    val hasArchived: Boolean = false,
    val showArchived: Boolean = false,
    /** The id of the accessory that is being unlinked or relinked right now. */
    val busyId: String? = null,
    val actionError: UiError? = null,
    /** "«Dachbox» gehört nicht mehr zu «Testwagen»." with an undo; the screen shows it for a moment. */
    val notice: InventoryNotice? = null,
    val candidates: List<LinkCandidate> = emptyList(),
    val candidatesLoading: Boolean = false,
    val candidatesError: UiError? = null,
    val linking: Boolean = false,
    val linkError: UiError? = null,
    /** The id of the asset that was just linked; the picker closes when it is set. */
    val linkedId: String? = null,
    /** "Offline. Stand: ..." while the list is the copy on the device, else null; linking and unlinking need the server. */
    val offlineText: String? = null,
) {
    /** Accessories exist but none is shown: all of them are archived. */
    val onlyArchived: Boolean get() = total > 0 && rows.isEmpty() && !showArchived
}

/** The accessories of one car: assets whose `parentAssetId` is the car. Lists, unlinks and links. */
class AccessoriesStore(
    private val app: HauswartApp,
    private val carId: String,
) : Store<AccessoriesState>(AccessoriesState()) {
    private var all: List<Asset> = emptyList()
    private var today = ""
    private var lastUnlinked: String? = null
    private var job: Job? = null

    init {
        onChange(app, "assets", "vehicles") { load() }
        load()
    }

    fun refresh() {
        load()
    }

    fun setShowArchived(value: Boolean) {
        update { it.copy(showArchived = value) }
        show()
    }

    /** Unlinks [id] from the car (`parentAssetId` null); the asset stays what it was, a device with its own page. */
    fun unlink(id: String) {
        val asset = all.firstOrNull { it.id == id } ?: return
        if (current.busyId != null) return
        update { it.copy(busyId = id, actionError = null) }
        launch({ e -> update { it.copy(busyId = null, actionError = e) } }) {
            app.api.assets.assetsUpdate(id, AssetsUpdateRequest(parentAssetId = Patch.of(null)))
            lastUnlinked = id
            update {
                it.copy(
                    busyId = null,
                    notice =
                        InventoryNotice(
                            tr("garage_accessory_unlinked_toast", "name" to asset.name, "vehicle" to it.carName),
                            undo = true,
                        ),
                )
            }
            app.changed("assets")
        }
    }

    /** Links the accessory that was unlinked last to the car again. */
    fun undo() {
        val id = lastUnlinked ?: return
        lastUnlinked = null
        update { it.copy(notice = null, busyId = id, actionError = null) }
        launch({ e -> update { it.copy(busyId = null, actionError = e) } }) {
            val saved = app.api.assets.assetsUpdate(id, AssetsUpdateRequest(parentAssetId = Patch.of(carId)))
            if (saved.parentAssetId != carId) {
                update { it.copy(busyId = null, actionError = UiError(tr("m_garage_accessories_unsupported"), "unsupported")) }
                return@launch
            }
            update { it.copy(busyId = null, notice = InventoryNotice(tr("toast_undone"))) }
            app.changed("assets")
        }
    }

    /** Opens the picker: reads the assets that can be linked. */
    fun openLinker() {
        update { it.copy(candidatesLoading = true, candidatesError = null, linkError = null, linkedId = null, candidates = emptyList()) }
        launch({ e -> update { it.copy(candidatesLoading = false, candidatesError = e) } }) {
            val carName = current.carName
            val candidates = linkCandidates(fetchAssets(app), carId)
            update {
                it.copy(
                    candidatesLoading = false,
                    candidates =
                        candidates.map { a ->
                            LinkCandidate(
                                id = a.id,
                                kind = a.kind,
                                name = a.name,
                                detail = candidateDetail(a),
                                moveHint =
                                    if (a.parentAssetId != null) {
                                        tr(
                                            "garage_accessory_move_hint",
                                            "name" to a.name,
                                            "from" to (a.parentAssetName ?: ""),
                                            "to" to carName,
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

    /** Links [id] to the car; one that belongs to another car moves here (the server does that). */
    fun link(id: String) {
        if (current.linking) return
        val candidate = current.candidates.firstOrNull { it.id == id } ?: return
        update { it.copy(linking = true, linkError = null) }
        launch({ e ->
            val fieldError = e.fields["parentAssetId"]
            val shown = if (fieldError != null) e.copy(message = tr("asset_error_parent")) else e
            update { it.copy(linking = false, linkError = shown) }
        }) {
            val saved = app.api.assets.assetsUpdate(id, AssetsUpdateRequest(parentAssetId = Patch.of(carId)))
            if (saved.parentAssetId != carId) {
                update { it.copy(linking = false, linkError = UiError(tr("m_garage_accessories_unsupported"), "unsupported")) }
                return@launch
            }
            update {
                it.copy(
                    linking = false,
                    linkedId = id,
                    notice = InventoryNotice(tr("garage_accessory_linked_toast", "name" to candidate.name, "vehicle" to it.carName)),
                )
            }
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
        job?.cancel()
        update { it.copy(loading = all.isEmpty() && it.carName.isEmpty(), error = null) }
        job = launch({ e -> update { it.copy(loading = false, error = e) } }) { read() }
    }

    private suspend fun read() {
        app.household.get()
        today = app.household.today()
        val reads = app.reads()
        val (car, accessories) =
            coroutineScope {
                val c = async { reads.asset(app, carId) }
                val a = async { reads.assets(app, parentAssetId = carId, includeArchived = true) }
                c.await() to a.await()
            }
        if (car.kind != "vehicle") {
            all = emptyList()
            update {
                it.copy(
                    loading = false,
                    error = UiError(tr("m_error_not_found"), "not_found"),
                    carName = "",
                    rows = emptyList(),
                    total = 0,
                    hasArchived = false,
                )
            }
            return
        }
        all = accessories
        update { it.copy(carName = car.name) }
        show()
        update { it.copy(loading = false, offlineText = reads.hint()) }
    }

    private fun show() {
        val shown = listedAccessories(all, current.showArchived)
        update {
            it.copy(
                rows = shown.map(::accessoryRow),
                total = all.size,
                hasArchived = all.any { a -> a.archivedAt != null },
            )
        }
    }

    private fun accessoryRow(asset: Asset): AccessoryRow =
        AccessoryRow(
            id = asset.id,
            kind = asset.kind,
            name = asset.name,
            subtitle = listOfNotNull(asset.manufacturer, asset.model).filter { it.isNotBlank() }.joinToString(" "),
            purchased = asset.purchaseDate?.let { tr("garage_accessory_purchased", "date" to Dates.format(it)) },
            archived = asset.archivedAt != null,
            warranty = if (asset.kind == "plant") null else warrantyInfoOf(asset, today),
        )
}
