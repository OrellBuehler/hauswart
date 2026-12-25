package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.FEATURE_FLOOR_PLANS
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.FloorPlan
import ch.orellbuehler.hauswart.api.generated.FloorPlanAssetsPlaceRequest
import ch.orellbuehler.hauswart.api.generated.FloorPlanRoom
import ch.orellbuehler.hauswart.api.generated.FloorPlanRoomsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.FloorPlansUpdateRequest
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.inventory.InventoryChoice
import ch.orellbuehler.hauswart.feature.inventory.assets
import ch.orellbuehler.hauswart.feature.inventory.rooms
import ch.orellbuehler.hauswart.feature.outbox.refusedTextFor
import ch.orellbuehler.hauswart.feature.outbox.waitingTextFor
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class PlanDevice(
    val assetId: String,
    val name: String,
    /** Category, manufacturer and model. */
    val detail: String,
    /** The number of its marker; 0 while it is not placed. */
    val number: Int,
    val highlighted: Boolean,
)

/** One room of the plan, opened. */
data class PlanRoomDetail(
    val id: String,
    /** Null when the shape stands for no room. */
    val roomId: String?,
    val name: String,
    /** "12.4 m² · 4.1 × 3 m". */
    val facts: String,
    val placed: List<PlanDevice>,
    /** The devices of the room that have no place yet. */
    val unplaced: List<PlanDevice>,
)

/** A room a shape can be given; [taken] when another shape stands for it, [chosen] when the chosen shape does. */
data class PlanRoomChoice(
    val id: String,
    val name: String,
    val taken: Boolean,
    val chosen: Boolean,
)

/** A step in one direction, for a screen reader's list of actions: a drag or a tap on the plan needs eyes. */
data class PlanStep(
    /** "20 cm nach links". */
    val label: String,
    val dx: Double,
    val dy: Double,
)

private const val STEP = 200.0

fun planSteps(): List<PlanStep> =
    listOf(
        PlanStep(tr("m_floorplan_step_left"), -STEP, 0.0),
        PlanStep(tr("m_floorplan_step_right"), STEP, 0.0),
        PlanStep(tr("m_floorplan_step_up"), 0.0, -STEP),
        PlanStep(tr("m_floorplan_step_down"), 0.0, STEP),
    )

data class FloorPlanState(
    val loading: Boolean = true,
    val error: UiError? = null,
    /** "Offline. Stand: ..." while the screen is the copy on the device, else null; every change needs the server. */
    val offlineText: String? = null,
    /** The server is from before the floor plans. */
    val unsupported: Boolean = false,
    /** More than one: the screen offers to choose. */
    val plans: List<InventoryChoice> = emptyList(),
    val planId: String? = null,
    val planName: String = "",
    /** "5 Räume · 78.2 m²". */
    val summary: String = "",
    /** The whole plan, or the opened room alone. Null for a plan without a room. */
    val picture: PlanPicture? = null,
    /** The opened room; null shows the whole plan. */
    val room: PlanRoomDetail? = null,
    /** The device whose place is asked for: the next tap on the plan is it. */
    val placingId: String? = null,
    /** "Tippe auf die Stelle, an der ... steht." */
    val placingText: String? = null,
    val arranging: Boolean = false,
    /** The room that is chosen while arranging. */
    val selectedId: String? = null,
    val selectedName: String? = null,
    val roomChoices: List<PlanRoomChoice> = emptyList(),
    val busy: Boolean = false,
    val actionError: UiError? = null,
    val notice: String? = null,
    /** A scan that waits in the outbox, and one the server refused. */
    val waitingText: String? = null,
    val refusedText: String? = null,
) {
    /** There is no plan yet: the screen explains how one is made. */
    val empty: Boolean get() = !loading && error == null && !unsupported && plans.isEmpty()
}

/**
 * The floor plans: the whole plan with its rooms, one room with the devices in it, placing devices and arranging rooms. It opens on the room
 * [shapeId] (a shape's id), on the shape of the room [roomId], or on the one where [assetId] stands, which is highlighted.
 */
class FloorPlanStore(
    private val app: HauswartApp,
    shapeId: String?,
    roomId: String?,
    private val assetId: String?,
) : Store<FloorPlanState>(FloorPlanState()) {
    private var plans: List<FloorPlan> = emptyList()
    private var rooms: List<Room> = emptyList()
    private var assets: List<Asset> = emptyList()
    private var loaded = false
    private var loading: Job? = null
    private var planId: String? = null
    private var openId: String? = shapeId
    private var startRoom: String? = roomId
    private var startAsset: String? = assetId

    /**
     * Moves are sent one after the other, also when the screen is left meanwhile; an answer of the server is not shown over moves that are
     * still on their way.
     */
    private val moves = Mutex()
    private var moving = 0

    /** What the picture shows while the rooms are arranged. */
    private var frame: PlanBox? = null

    init {
        onChange(app, "floorPlans", "rooms", "assets") { load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect {
                update {
                    it.copy(
                        waitingText = waitingTextFor(app, FLOOR_PLAN_SCAN),
                        refusedText = refusedTextFor(app, FLOOR_PLAN_SCAN, withReason = true),
                    )
                }
            }
        }
    }

    fun refresh() {
        load()
    }

    fun choosePlan(id: String) {
        if (id == planId) return
        planId = id
        openId = null
        update { it.copy(arranging = false, selectedId = null, placingId = null) }
        show()
    }

    fun openRoom(id: String) {
        openId = id
        update { it.copy(arranging = false, selectedId = null, placingId = null) }
        show()
    }

    /** Back to the whole plan. */
    fun closeRoom() {
        openId = null
        update { it.copy(placingId = null) }
        show()
    }

    /** A tap on the plan at a point in its millimetres: places the device that is being placed, chooses a room while arranging, else opens the room. */
    fun tap(
        x: Double,
        y: Double,
    ) {
        if (current.placingId != null) {
            placeAt(x, y)
            return
        }
        if (current.room != null) return
        val shape = current.picture?.shapeAt(x, y)
        if (current.arranging) select(shape?.id) else shape?.let { openRoom(it.id) }
    }

    fun startPlacing(assetId: String) {
        if (current.room == null || current.busy) return
        update { it.copy(placingId = assetId, actionError = null) }
        show()
    }

    fun cancelPlacing() {
        update { it.copy(placingId = null) }
        show()
    }

    private fun placeAt(
        x: Double,
        y: Double,
    ) {
        val id = current.placingId ?: return
        val shape = openShape() ?: return
        put(id, shape, placementOf(shape).undo(PlanPoint(x, y)))
    }

    /** Places a device without a tap, for somebody who cannot see the plan; [stepDevice] moves it on from there. */
    fun placeInMiddle(assetId: String) {
        val shape = openShape() ?: return
        put(assetId, shape, labelPoint(floorOf(shape.geometry)))
    }

    /** Moves a placed device by a distance in millimetres of the plan. */
    fun stepDevice(
        assetId: String,
        dx: Double,
        dy: Double,
    ) {
        val shape = openShape() ?: return
        val asset = shape.assets.firstOrNull { it.assetId == assetId } ?: return
        val at = placementOf(shape).apply(PlanPoint(asset.x.toDouble(), asset.y.toDouble()))
        put(assetId, shape, placementOf(shape).undo(PlanPoint(at.x + dx, at.y + dy)))
    }

    private fun put(
        id: String,
        shape: FloorPlanRoom,
        point: PlanPoint,
    ) {
        if (current.busy) return
        val at = onFloor(floorOf(shape.geometry), point)
        val name = deviceName(id)
        act {
            app.api.floorPlans.floorPlanAssetsPlace(id, FloorPlanAssetsPlaceRequest(shape.id, at.x.toMm(), at.y.toMm()))
            update { it.copy(placingId = null, notice = tr("floorplan_placed_toast", "name" to name)) }
        }
    }

    fun takeOff(assetId: String) {
        act { app.api.floorPlans.floorPlanAssetsRemove(assetId) }
    }

    fun startArranging() {
        if (current.room != null || plan() == null) return
        update { it.copy(arranging = true, selectedId = null) }
        show()
    }

    fun stopArranging() {
        update { it.copy(arranging = false, selectedId = null) }
        show()
    }

    fun select(id: String?) {
        update { it.copy(selectedId = id) }
        show()
    }

    /** Moves the chosen room by a distance in millimetres of the plan. */
    fun moveSelected(
        dx: Double,
        dy: Double,
    ) {
        val shape = selectedShape() ?: return
        if (dx == 0.0 && dy == 0.0) return
        lay(shape, placementOf(shape).let { it.copy(x = it.x + dx, y = it.y + dy) })
    }

    /** Turns the chosen room by a quarter, about the middle of what one sees of it. */
    fun turnSelected() {
        val shape = selectedShape() ?: return
        lay(shape, quarterTurn(shape))
    }

    private fun lay(
        shape: FloorPlanRoom,
        placement: Placement,
    ) {
        val plan = planId ?: return
        val moved = shape.copy(x = placement.x.toMm(), y = placement.y.toMm(), rotation = turned(placement.rotation).toLong())
        replace(moved)
        moving++
        update { it.copy(actionError = null) }

        fun answered() {
            moving--
            if (moving == 0) app.changed("floorPlans")
        }
        launchIn(app.background, { e ->
            update { it.copy(actionError = e) }
            answered()
        }) {
            moves.withLock {
                app.api.floorPlans.floorPlanRoomsUpdate(
                    plan,
                    shape.id,
                    FloorPlanRoomsUpdateRequest(x = moved.x, y = moved.y, rotation = moved.rotation),
                )
            }
            answered()
        }
    }

    /** Says which room a shape stands for ("" for none); the devices that stand in it move there. */
    fun assignRoom(
        shapeId: String,
        roomId: String,
    ) {
        val plan = planId ?: return
        if (plan()
                ?.rooms
                ?.firstOrNull { it.id == shapeId }
                ?.roomId
                .orEmpty() == roomId
        ) {
            return
        }
        act {
            app.api.floorPlans.floorPlanRoomsUpdate(
                plan,
                shapeId,
                FloorPlanRoomsUpdateRequest(roomId = Patch.of(roomId.ifEmpty { null })),
            )
        }
    }

    fun removeRoom(shapeId: String) {
        val plan = planId ?: return
        act {
            app.api.floorPlans.floorPlanRoomsDelete(plan, shapeId)
            if (openId == shapeId) openId = null
            update { it.copy(selectedId = null, placingId = null) }
        }
    }

    fun rename(name: String) {
        val plan = planId ?: return
        val clean = name.trim()
        if (clean.isEmpty() || clean == plan()?.name) return
        act { app.api.floorPlans.floorPlansUpdate(plan, FloorPlansUpdateRequest(name = clean)) }
    }

    fun deletePlan() {
        val plan = plan() ?: return
        act {
            app.api.floorPlans.floorPlansDelete(plan.id)
            planId = null
            openId = null
            update { it.copy(arranging = false, selectedId = null, notice = tr("floorplan_deleted_toast", "name" to plan.name)) }
        }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    fun dismissNotice() {
        update { it.copy(notice = null) }
    }

    private fun act(block: suspend () -> Unit) {
        if (current.busy) return
        update { it.copy(busy = true, actionError = null) }
        launch({ e -> update { it.copy(busy = false, actionError = e) } }) {
            block()
            update { it.copy(busy = false) }
            app.changed(*PLAN_TOPICS.toTypedArray())
        }
    }

    private fun plan(): FloorPlan? = plans.firstOrNull { it.id == planId }

    private fun openShape(): FloorPlanRoom? = openId?.let { id -> plan()?.rooms?.firstOrNull { it.id == id } }

    private fun selectedShape(): FloorPlanRoom? = current.selectedId?.let { id -> plan()?.rooms?.firstOrNull { it.id == id } }

    private fun replace(shape: FloorPlanRoom) {
        plans =
            plans.map { plan ->
                if (plan.id ==
                    planId
                ) {
                    plan.copy(rooms = plan.rooms.map { if (it.id == shape.id) shape else it })
                } else {
                    plan
                }
            }
        show()
    }

    private fun deviceName(id: String): String =
        assets.firstOrNull { it.id == id }?.name
            ?: plans
                .flatMap { p -> p.rooms.flatMap { it.assets } }
                .firstOrNull { it.assetId == id }
                ?.name
                .orEmpty()

    /** A write reports several topics at once: only the last of the loads they start goes on. */
    private fun load() {
        update { it.copy(loading = !loaded, error = null) }
        loading?.cancel()
        loading = launch({ e -> update { it.copy(loading = false, error = e) } }) { read() }
    }

    private suspend fun read() {
        app.household.get()
        val supported = app.household.supports(FEATURE_FLOOR_PLANS)
        val reads = app.reads()
        val (loadedPlans, loadedRooms, loadedAssets) =
            coroutineScope {
                val p = async { reads.floorPlans(app) }
                val r = async { reads.rooms(app) }
                val a = async { reads.assets(app) }
                Triple(p.await(), r.await(), a.await())
            }
        if (moving > 0) return
        plans = loadedPlans
        rooms = loadedRooms
        assets = loadedAssets
        if (!loaded) startAt()
        loaded = true
        if (plan() ==
            null
        ) {
            planId = plans.firstOrNull { p -> openId != null && p.rooms.any { it.id == openId } }?.id ?: plans.firstOrNull()?.id
        }
        if (openShape() == null) openId = null
        show { it.copy(loading = false, error = null, unsupported = !supported, offlineText = reads.hint()) }
    }

    /** Opens the plan where the screen was asked to start. */
    private fun startAt() {
        val shapes = plans.flatMap { plan -> plan.rooms.map { plan to it } }
        val start =
            shapes.firstOrNull { (_, shape) ->
                when {
                    openId != null -> shape.id == openId
                    startAsset != null -> shape.assets.any { it.assetId == startAsset }
                    startRoom != null -> shape.roomId == startRoom
                    else -> false
                }
            } ?: return
        planId = start.first.id
        openId = start.second.id
    }

    private fun show(and: (FloorPlanState) -> FloorPlanState = { it }) {
        val plan = plan()
        val open = openShape()
        val onPlan = plans.flatMap { p -> p.rooms.mapNotNull { it.roomId } }.toSet()
        val arranging = current.arranging && plan != null && open == null
        val picture =
            pictureOf((open?.let(::listOf) ?: plan?.rooms.orEmpty()).map { r -> toDraw(r, assetId) })
                ?.let { if (arranging) it.heldStill(frame) else it }
        frame = picture?.box.takeIf { arranging }
        update {
            val placing = it.placingId?.takeIf { open != null }
            val chosenRoom = plan?.rooms?.firstOrNull { r -> r.id == it.selectedId }?.roomId
            and(
                it.copy(
                    plans = plans.map { p -> InventoryChoice(p.id, p.name) },
                    planId = plan?.id,
                    planName = plan?.name.orEmpty(),
                    summary = plan?.let(::summaryOf).orEmpty(),
                    picture = picture,
                    room = open?.let(::detailOf),
                    placingId = placing,
                    placingText = placing?.let { id -> tr("floorplan_place_hint", "name" to deviceName(id)) },
                    selectedId = it.selectedId?.takeIf { id -> plan?.rooms?.any { r -> r.id == id } == true },
                    selectedName = plan?.rooms?.firstOrNull { r -> r.id == it.selectedId }?.let(::nameOf),
                    arranging = arranging,
                    roomChoices =
                        rooms.map { r ->
                            val chosen = r.id == chosenRoom
                            PlanRoomChoice(r.id, r.name, taken = r.id in onPlan && !chosen, chosen = chosen)
                        },
                ),
            )
        }
    }

    private fun detailOf(shape: FloorPlanRoom): PlanRoomDetail {
        val placed = sortedAssets(shape)
        val here = placed.map { it.assetId }.toSet()
        return PlanRoomDetail(
            id = shape.id,
            roomId = shape.roomId,
            name = nameOf(shape),
            facts = areaText(polygonArea(floorOf(shape.geometry))) + " · " + sizeText(floorOf(shape.geometry)),
            placed =
                placed.mapIndexed { index, asset ->
                    PlanDevice(
                        assetId = asset.assetId,
                        name = asset.name,
                        detail = assets.firstOrNull { it.id == asset.assetId }?.let(::deviceDetail) ?: asset.category.orEmpty(),
                        number = index + 1,
                        highlighted = asset.assetId == assetId,
                    )
                },
            unplaced =
                assets
                    .filter {
                        shape.roomId != null &&
                            it.roomId == shape.roomId &&
                            it.id !in here &&
                            it.kind != "vehicle" &&
                            it.archivedAt == null
                    }.sortedBy { it.name.lowercase() }
                    .map { PlanDevice(it.id, it.name, deviceDetail(it), number = 0, highlighted = it.id == assetId) },
        )
    }
}

private fun deviceDetail(asset: Asset): String = listOfNotNull(asset.category, asset.manufacturer, asset.model).joinToString(" · ")

internal fun summaryOf(plan: FloorPlan): String =
    tr(
        "floorplan_summary",
        "count" to plan.rooms.size,
        "area" to oneDecimal(plan.rooms.sumOf { polygonArea(floorOf(it.geometry)) } / 1_000_000),
    )

/** [shape] a quarter further, its middle where it was. */
internal fun quarterTurn(shape: FloorPlanRoom): Placement {
    val before = placementOf(shape)
    val middle = boxOf(floorOf(shape.geometry)).middle
    val stays = before.apply(middle)
    val rotation = turned(before.rotation + 90)
    val turnedMiddle = rotate(middle, rotation)
    return Placement(stays.x - turnedMiddle.x, stays.y - turnedMiddle.y, rotation)
}

data class FloorPlanSpotState(
    /** The room on its plan; null while it is on none (or none is known). */
    val picture: PlanPicture? = null,
    /** The shape to open. */
    val shapeId: String? = null,
)

/**
 * Where a room ([roomId]) or a device ([assetId]) is on the floor plan, for the card on its own page. A plan that cannot be read shows no
 * card: the page is about something else, and the floor plan's own screen says what is wrong.
 */
class FloorPlanSpotStore(
    private val app: HauswartApp,
    private val roomId: String?,
    private val assetId: String?,
) : Store<FloorPlanSpotState>(FloorPlanSpotState()) {
    private var loading: Job? = null

    init {
        onChange(app, "floorPlans", "rooms", "assets") { load() }
        load()
    }

    private fun load() {
        loading?.cancel()
        loading =
            launch({ update { FloorPlanSpotState() } }) {
                val shape =
                    app
                        .reads()
                        .floorPlans(app)
                        .flatMap { it.rooms }
                        .firstOrNull { shape ->
                            if (assetId !=
                                null
                            ) {
                                shape.assets.any { it.assetId == assetId }
                            } else {
                                shape.roomId == roomId
                            }
                        }
                update { FloorPlanSpotState(shape?.let { pictureOf(listOf(toDraw(it, assetId))) }, shape?.id) }
            }
    }
}
