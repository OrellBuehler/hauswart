package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.FEATURE_FLOOR_PLANS
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.FloorPlan
import ch.orellbuehler.hauswart.api.generated.FloorPlanGeometry
import ch.orellbuehler.hauswart.api.generated.FloorPlanRoom
import ch.orellbuehler.hauswart.api.generated.FloorPlansSaveScanRequest
import ch.orellbuehler.hauswart.api.generated.FloorPlansSaveScanRequestRoomsItem
import ch.orellbuehler.hauswart.api.generated.FloorPlansSaveScanRequestRoomsItemAssetsItem
import ch.orellbuehler.hauswart.api.generated.FloorPlansSaveScanRequestRoomsItemAssetsItemNewAsset
import ch.orellbuehler.hauswart.api.generated.FloorPlansSaveScanRequestRoomsItemNewRoom
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.inventory.InventoryChoice
import ch.orellbuehler.hauswart.feature.inventory.assets
import ch.orellbuehler.hauswart.feature.inventory.rooms
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.newRequestKey
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/** A choice of the review: nothing (no room, or the device is not taken over). */
const val SCAN_CHOICE_NONE = ""

/** A choice of the review: a new room, a new device or a new plan. */
const val SCAN_CHOICE_NEW = "new"

/** Something the scanner recognised that can become a device. */
data class ScannedDevice(
    val index: Int,
    /** "Kühlschrank". */
    val label: String,
    /** The id of a device, [SCAN_CHOICE_NEW] or [SCAN_CHOICE_NONE]. */
    val choice: String,
    /** The name of the new device. */
    val newName: String,
    val options: List<InventoryChoice>,
    val nameError: String?,
)

data class ScannedRoom(
    val id: Int,
    val picture: PlanPicture,
    /** "12.4 m² · 4.1 × 3 m". */
    val facts: String,
    /** The id of a room, [SCAN_CHOICE_NEW] or [SCAN_CHOICE_NONE]. */
    val choice: String,
    val newName: String,
    val options: List<InventoryChoice>,
    /** The room is on a plan already: its shape is replaced and its devices keep their places. */
    val replaces: Boolean,
    val devices: List<ScannedDevice>,
    val nameError: String?,
)

data class RoomScanState(
    val loading: Boolean = true,
    val error: UiError? = null,
    /** The server is from before the floor plans: there is nothing to save a scan to. */
    val unsupported: Boolean = false,
    val rooms: List<ScannedRoom> = emptyList(),
    /** What the plan will look like with these rooms. */
    val preview: PlanPicture? = null,
    /** The plans, and a new one last. */
    val planOptions: List<InventoryChoice> = emptyList(),
    val planChoice: String = SCAN_CHOICE_NEW,
    val planName: String = "",
    val planNameError: String? = null,
    /** Recognised devices nothing was chosen for: "create all" makes new ones of them. */
    val missing: Int = 0,
    val saving: Boolean = false,
    val saveError: UiError? = null,
    /** The scan was stored: the plan to open. */
    val savedPlanId: String? = null,
    /** The scan is kept on the device and goes when the server answers. */
    val queued: Boolean = false,
)

private class Pick(
    var choice: String,
    var name: String,
)

private class DraftRoom(
    val id: Int,
    val recording: RoomRecording,
) {
    val type = roomTypeOf(recording)
    var choice = SCAN_CHOICE_NONE
    var name = ""
    var touched = false

    /** The things the review asks about, by their index in the recording. */
    val things: List<Int> = recording.things.indices.filter { recording.things[it].kind in DEVICE_KINDS }
    val picks: Map<Int, Pick> = things.associateWith { Pick(SCAN_CHOICE_NONE, newDeviceName(recording.things[it].kind)) }

    /** The things the person decided about: a suggestion never changes these. */
    val decided = mutableSetOf<Int>()

    /** The room by itself, for its picture. */
    val alone: FloorPlanGeometry = layOut(listOf(recording)).single().geometry
}

/**
 * A scan from its first room to the saved plan. The phone's scanner measures; the app hands every finished room over with [addRoom]. The
 * store says which room it probably is and which devices of the household stand in it, the person corrects that, and [save] stores
 * everything in one request. Nothing is made without being asked for: a recognised device that is not in the household is only taken over
 * when the person says so ([createMissing], or its own choice).
 *
 * [roomId] is the room the scan was started from (the first room scanned is that one), [startPlan] the plan it was started from.
 */
class RoomScanStore(
    private val app: HauswartApp,
    private val roomId: String?,
    private val startPlan: String?,
) : Store<RoomScanState>(RoomScanState()) {
    private val drafts = mutableListOf<DraftRoom>()
    private var counter = 0
    private var plans: List<FloorPlan> = emptyList()
    private var rooms: List<Room> = emptyList()
    private var assets: List<Asset> = emptyList()
    private var planChosen = false
    private var showErrors = false
    private var laid: List<LaidRoom> = emptyList()

    /** The key belongs to the scan: a save that is tried again never makes the plan twice. */
    private var key = newRequestKey()
    private var sent: FloorPlansSaveScanRequest? = null

    init {
        load()
    }

    fun refresh() {
        load()
    }

    /** Adds a finished room; false when the scan holds no room (it was ended before the floor was seen). */
    fun addRoom(recording: RoomRecording): Boolean {
        if (!recording.usable) return false
        drafts += DraftRoom(counter++, recording)
        suggest()
        return true
    }

    fun removeRoom(id: Int) {
        drafts.removeAll { it.id == id }
        suggest()
    }

    fun chooseRoom(
        id: Int,
        choice: String,
    ) {
        val draft = draft(id) ?: return
        draft.choice = choice
        draft.touched = true
        if (choice == SCAN_CHOICE_NEW && draft.name.isEmpty()) draft.name = roomNameFor(draft.type)
        suggest()
    }

    fun nameRoom(
        id: Int,
        name: String,
    ) {
        draft(id)?.name = name
        show()
    }

    fun chooseDevice(
        id: Int,
        index: Int,
        choice: String,
    ) {
        val draft = draft(id) ?: return
        val pick = draft.picks[index] ?: return
        pick.choice = choice
        draft.decided += index
        suggest()
    }

    fun nameDevice(
        id: Int,
        index: Int,
        name: String,
    ) {
        draft(id)?.picks?.get(index)?.name = name
        show()
    }

    /** Makes new devices of the recognised ones that nothing was chosen for. */
    fun createMissing() {
        drafts.forEach { draft ->
            missingOf(draft).forEach { index ->
                draft.picks.getValue(index).choice = SCAN_CHOICE_NEW
                draft.decided += index
            }
        }
        show()
    }

    fun choosePlan(choice: String) {
        planChosen = true
        update { it.copy(planChoice = choice) }
        suggest()
    }

    fun namePlan(name: String) {
        update { it.copy(planName = name) }
        show()
    }

    fun dismissSaveError() {
        update { it.copy(saveError = null) }
    }

    fun save() {
        if (current.saving || drafts.isEmpty()) return
        showErrors = true
        show()
        val state = current
        if (state.planNameError != null || state.rooms.any { r -> r.nameError != null || r.devices.any { it.nameError != null } }) return
        val body = request()
        // another request under the same key would be refused: what changed after a failed save is a new one
        if (sent != null && sent != body) key = newRequestKey()
        sent = body
        update { it.copy(saving = true, saveError = null) }
        launch({ e -> update { it.copy(saving = false, saveError = e) } }) {
            when (val delivery = scanDelivery(app, body, drafts.joinToString(", ", transform = ::titleOf), key)) {
                is Delivery.Sent -> update { it.copy(saving = false, savedPlanId = delivery.value.id) }
                Delivery.Queued -> update { it.copy(saving = false, queued = true) }
            }
        }
    }

    private fun load() {
        update { it.copy(loading = true, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            app.household.get()
            val supported = app.household.supports(FEATURE_FLOOR_PLANS)
            val reads = app.reads()
            coroutineScope {
                val p = async { reads.floorPlans(app) }
                val r = async { reads.rooms(app) }
                val a = async { reads.assets(app) }
                plans = p.await()
                rooms = r.await()
                assets = a.await()
            }
            update {
                it.copy(
                    planChoice = if (planChosen) it.planChoice else firstPlan()?.id ?: SCAN_CHOICE_NEW,
                    planName = it.planName.ifEmpty { tr("m_floorplan_default_name") },
                )
            }
            suggest { it.copy(loading = false, unsupported = !supported) }
        }
    }

    /** The plan the scan was started from, that of the room it was started from, else the first one. */
    private fun firstPlan(): FloorPlan? =
        plans.firstOrNull { it.id == startPlan }
            ?: plans.firstOrNull { plan -> roomId != null && plan.rooms.any { it.roomId == roomId } }
            ?: plans.firstOrNull()

    private fun draft(id: Int): DraftRoom? = drafts.firstOrNull { it.id == id }

    private fun shapes(): List<FloorPlanRoom> = plans.flatMap { it.rooms }

    private fun missingOf(draft: DraftRoom): List<Int> =
        draft.things.filter {
            it !in draft.decided &&
                draft.picks.getValue(it).choice == SCAN_CHOICE_NONE &&
                draft.recording.things[it].kind in APPLIANCE_KINDS
        }

    /** Works out again what the person has not decided: the rooms, then the devices (a device follows the room), then where everything lies. */
    private fun suggest(and: (RoomScanState) -> RoomScanState = { it }) {
        val onPlan = shapes().mapNotNull { it.roomId }.toSet()
        val taken = drafts.filter { it.touched && it.choice != SCAN_CHOICE_NEW }.map { it.choice }.toMutableSet()
        drafts.filter { !it.touched }.forEach { draft ->
            val start = roomId?.takeIf { draft === drafts.first() && it !in taken }?.let { id -> rooms.firstOrNull { it.id == id } }
            val room = start ?: suggestRoom(draft.type, rooms, onPlan, taken)
            draft.choice = room?.id ?: SCAN_CHOICE_NEW
            if (room != null) {
                taken += room.id
            } else if (draft.name.isEmpty()) {
                draft.name = roomNameFor(draft.type)
            }
        }
        val given = drafts.flatMap { d -> d.decided.map { d.picks.getValue(it).choice } }.filter { it != SCAN_CHOICE_NEW }.toMutableSet()
        drafts.forEach { draft ->
            val open = draft.things.filter { it !in draft.decided }
            val room = draft.choice.takeIf { it != SCAN_CHOICE_NEW && it != SCAN_CHOICE_NONE }
            matchDevices(open.map { draft.recording.things[it].kind }, assets, room, given).forEachIndexed { i, asset ->
                draft.picks.getValue(open[i]).choice = asset?.id ?: SCAN_CHOICE_NONE
                if (asset != null) given += asset.id
            }
        }
        val before =
            drafts
                .mapIndexedNotNull {
                    i,
                    d,
                    ->
                    shapes().firstOrNull { it.roomId != null && it.roomId == d.choice }?.let { i to it }
                }.toMap()
        laid = layOut(drafts.map { it.recording }, planOf(current.planChoice)?.rooms.orEmpty(), before)
        show(and)
    }

    private fun planOf(choice: String): FloorPlan? = plans.firstOrNull { it.id == choice }

    private fun titleOf(draft: DraftRoom): String =
        when (draft.choice) {
            SCAN_CHOICE_NONE -> tr("floorplan_no_room")
            SCAN_CHOICE_NEW -> draft.name.trim().ifEmpty { tr("m_floorplan_new_room") }
            else -> rooms.firstOrNull { it.id == draft.choice }?.name.orEmpty()
        }

    private fun show(and: (RoomScanState) -> RoomScanState = { it }) {
        val shapes = shapes()
        val chosenRooms = drafts.map { it.choice }.toSet()
        val replaced = shapes.filter { it.roomId != null && it.roomId in chosenRooms }.map { it.id }.toSet()
        val missingName = tr("m_field_required")
        update {
            and(it).copy(
                rooms = drafts.map { draft -> roomView(draft, replaced, missingName) },
                preview =
                    pictureOf(
                        planOf(it.planChoice)
                            ?.rooms
                            .orEmpty()
                            .filter { r -> r.id !in replaced }
                            .map { r -> shapeOf(r) } +
                            drafts.mapIndexed { i, draft ->
                                shapeOf("scan-${draft.id}", titleOf(draft), laid[i].geometry, laid[i].placement, emptyList())
                            },
                    ),
                planOptions =
                    plans.map { p -> InventoryChoice(p.id, p.name) } + InventoryChoice(SCAN_CHOICE_NEW, tr("m_floorplan_new_plan")),
                planNameError = missingName.takeIf { _ -> showErrors && it.planChoice == SCAN_CHOICE_NEW && it.planName.isBlank() },
                missing = drafts.sumOf { d -> missingOf(d).size },
            )
        }
    }

    private fun roomView(
        draft: DraftRoom,
        replaced: Set<String>,
        missingName: String,
    ): ScannedRoom {
        val floor = floorOf(draft.alone)
        val elsewhere = drafts.filter { it !== draft }.map { it.choice }.toSet()
        return ScannedRoom(
            id = draft.id,
            picture = pictureOf(listOf(shapeOf("${draft.id}", titleOf(draft), draft.alone, Placement(0.0, 0.0, 0.0), emptyList())))!!,
            facts = areaText(polygonArea(floor)) + " · " + sizeText(floor),
            choice = draft.choice,
            newName = draft.name,
            options =
                rooms.filter { it.id !in elsewhere }.map { InventoryChoice(it.id, it.name) } +
                    InventoryChoice(SCAN_CHOICE_NEW, tr("m_floorplan_new_room")) +
                    InventoryChoice(SCAN_CHOICE_NONE, tr("floorplan_no_room")),
            replaces = shapes().any { it.id in replaced && it.roomId == draft.choice },
            devices = draft.things.map { deviceView(draft, it, missingName) },
            nameError = missingName.takeIf { showErrors && draft.choice == SCAN_CHOICE_NEW && draft.name.isBlank() },
        )
    }

    private fun deviceView(
        draft: DraftRoom,
        index: Int,
        missingName: String,
    ): ScannedDevice {
        val pick = draft.picks.getValue(index)
        val elsewhere = drafts.flatMap { d -> d.picks.filter { d !== draft || it.key != index }.map { it.value.choice } }.toSet()
        return ScannedDevice(
            index = index,
            label = thingLabel(draft.recording.things[index].kind),
            choice = pick.choice,
            newName = pick.name,
            options =
                listOf(
                    InventoryChoice(SCAN_CHOICE_NONE, tr("m_floorplan_device_none")),
                    InventoryChoice(SCAN_CHOICE_NEW, tr("m_floorplan_device_new")),
                ) +
                    assets
                        .filter { it.kind != "vehicle" && it.kind != "plant" && it.id !in elsewhere }
                        .sortedWith(compareBy({ it.roomId != draft.choice }, { it.name.lowercase() }))
                        .map { InventoryChoice(it.id, listOfNotNull(it.name, it.roomName).joinToString(" · ")) },
            nameError = missingName.takeIf { showErrors && pick.choice == SCAN_CHOICE_NEW && pick.name.isBlank() },
        )
    }

    private fun request(): FloorPlansSaveScanRequest {
        val plan = planOf(current.planChoice)
        return FloorPlansSaveScanRequest(
            planId = plan?.id,
            name = if (plan == null) current.planName.trim() else null,
            rooms =
                drafts.mapIndexed { i, draft ->
                    val room = laid[i]
                    FloorPlansSaveScanRequestRoomsItem(
                        roomId = draft.choice.takeIf { it != SCAN_CHOICE_NEW && it != SCAN_CHOICE_NONE },
                        newRoom =
                            if (draft.choice == SCAN_CHOICE_NEW) {
                                FloorPlansSaveScanRequestRoomsItemNewRoom(draft.name.trim(), roomIconFor(draft.type))
                            } else {
                                null
                            },
                        x = room.placement.x.toMm(),
                        y = room.placement.y.toMm(),
                        rotation = room.placement.rotation.toLong(),
                        geometry = room.geometry,
                        assets =
                            draft.picks
                                .filter { it.key < room.geometry.objects.size && it.value.choice != SCAN_CHOICE_NONE }
                                .map { (index, pick) ->
                                    val at = room.geometry.objects[index]
                                    val new = pick.choice == SCAN_CHOICE_NEW
                                    FloorPlansSaveScanRequestRoomsItemAssetsItem(
                                        assetId = if (new) null else pick.choice,
                                        newAsset =
                                            if (new) {
                                                FloorPlansSaveScanRequestRoomsItemAssetsItemNewAsset(
                                                    pick.name.trim(),
                                                )
                                            } else {
                                                null
                                            },
                                        x = at.x,
                                        y = at.y,
                                    )
                                },
                    )
                },
        )
    }
}
