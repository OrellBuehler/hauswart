package ch.orellbuehler.hauswart.android.ui.nav

import android.net.Uri

/**
 * Every destination another feature may link to. A feature registers its routes in its own
 * `<Feature>Nav.kt` (`fun NavGraphBuilder.<feature>Graph(nav: NavController)`) and may add private
 * routes there; whatever other features link to is named here. Ids go through [arg]. The `*_ROUTE`
 * constants are the patterns the destinations are registered with.
 */
object Routes {
    const val HOME = "home"
    const val TASKS = "tasks"
    const val COSTS = "costs"
    const val MORE = "more"

    const val APPOINTMENTS = "appointments"
    const val INVENTORY = "inventory"
    const val GARAGE = "garage"
    const val ROOMS = "rooms"
    const val PLANTS = "plants"
    const val DOCS = "docs"
    const val DOCUMENTS = "documents"
    const val DEFECTS = "defects"
    const val PARTS = "parts"
    const val CONTACTS = "contacts"
    const val EMERGENCY = "emergency"
    const val WARRANTIES = "warranties"
    const val INSURANCE = "insurance"
    const val NOTIFICATIONS = "notifications"
    const val SEARCH = "search"
    const val SETTINGS = "settings"
    const val OUTBOX = "outbox"

    const val ACTIVITY_ROUTE = "activity?type={type}&id={id}"

    const val TASK_ROUTE = "tasks/{id}"
    const val TASKS_DUE_ROUTE = "tasks/due/{due}"
    const val TASK_NEW_ROUTE = "tasks/new?assetId={assetId}"
    const val APPOINTMENT_ROUTE = "appointments/{id}"
    const val ASSET_ROUTE = "assets/{id}?part={part}"
    const val ASSET_NEW_ROUTE = "assets/new?kind={kind}&roomId={roomId}&parentId={parentId}"
    const val CAR_ROUTE = "garage/{id}"
    const val CAR_SERVICE_ROUTE = "garage/{id}/service"
    const val CAR_PAPERS_ROUTE = "garage/{id}/papers"
    const val CAR_ACCESSORIES_ROUTE = "garage/{id}/accessories"
    const val ROOM_ROUTE = "rooms/{id}"
    const val FLOOR_PLAN_ROUTE = "floor-plan?shape={shape}&room={room}&asset={asset}"
    const val DOC_ROUTE = "docs/{slug}"
    const val DEFECT_ROUTE = "defects/{id}"
    const val PART_ROUTE = "parts/{id}"
    const val CONTACT_ROUTE = "contacts/{id}"
    const val COST_ROUTE = "costs/entry/{id}"
    const val COST_NEW_ROUTE = "costs/new?book={book}&asset={asset}"
    const val COSTS_QUICK_ROUTE = "costs/quick?book={book}"
    const val COSTS_BALANCES_ROUTE = "costs/balances?book={book}"
    const val INSURANCE_ROUTE = "insurance/{id}"

    // Defects: the form is a screen of its own so that devices and rooms can record a defect.
    const val DEFECT_NEW_ROUTE = "defects/new?assetId={assetId}&roomId={roomId}"

    // Settings sub-screens
    const val SETTINGS_NOTIFICATIONS = "settings/notifications"
    const val SETTINGS_REMINDERS = "settings/reminders"
    const val SETTINGS_HOUSEHOLD = "settings/household"
    const val SETTINGS_INTEGRATIONS = "settings/integrations"
    const val SETTINGS_INTEGRATION_ROUTE = "settings/integrations/{kind}"
    const val SETTINGS_CALENDAR = "settings/calendar"
    const val SETTINGS_LICENSES = "settings/licenses"

    // Costs: the forecast, budgets, recurring costs, the finance inbox, receipts, books and tags
    const val COSTS_FORECAST = "costs/forecast"
    const val COSTS_BUDGETS = "costs/budgets"
    const val COSTS_RECURRING = "costs/recurring"
    const val RECURRING_ROUTE = "costs/recurring/{id}"
    const val COSTS_INBOX = "costs/inbox"
    const val COSTS_RECEIPTS_ROUTE = "costs/receipts?status={status}"
    const val COSTS_REVIEW = "costs/review"
    const val COSTS_REPORT_ROUTE = "costs/report?book={book}&year={year}"
    const val COST_BOOKS = "costs/books"
    const val COST_TAGS = "costs/tags"

    // Appointments: the form is a screen of its own so that the cards on tasks, devices and contacts can link to it.
    const val APPOINTMENT_NEW_ROUTE =
        "appointments/new?taskId={taskId}&assetId={assetId}&contactId={contactId}&occurrenceKey={occurrenceKey}"
    const val APPOINTMENT_EDIT_ROUTE = "appointments/{id}/edit"

    fun appointmentNew(
        taskId: String = "",
        assetId: String = "",
        contactId: String = "",
        occurrenceKey: String = "",
    ): String {
        val query =
            listOf("taskId" to taskId, "assetId" to assetId, "contactId" to contactId, "occurrenceKey" to occurrenceKey)
                .filter { it.second.isNotEmpty() }
                .joinToString("&") { "${it.first}=${arg(it.second)}" }
        return "appointments/new" + if (query.isEmpty()) "" else "?$query"
    }

    fun appointmentEdit(id: String) = "appointments/${arg(id)}/edit"

    fun task(id: String) = "tasks/${arg(id)}"

    /** The task list with the tasks behind a count of the dashboard. */
    fun tasksDue(due: String) = "tasks/due/${arg(due)}"

    fun taskNew(assetId: String? = null) = "tasks/new" + (assetId?.let { "?assetId=${arg(it)}" } ?: "")

    fun appointment(id: String) = "appointments/${arg(id)}"

    /** An asset; for a vehicle [part] (tires, service, energy, papers, accessories) is the part of its car that opens, any other asset ignores it. */
    fun asset(
        id: String,
        part: String? = null,
    ) = "assets/${arg(id)}" + if (part == null) "" else "?part=${arg(part)}"

    /** The form for a new asset; [kind] is device, plant, vehicle, fixture or other, [parentId] the car a new accessory belongs to. */
    fun assetNew(
        kind: String? = null,
        roomId: String? = null,
        parentId: String? = null,
    ): String {
        val query =
            listOfNotNull(
                kind?.let { "kind=${arg(it)}" },
                roomId?.let { "roomId=${arg(it)}" },
                parentId?.let { "parentId=${arg(it)}" },
            ).joinToString("&")
        return "assets/new" + if (query.isEmpty()) "" else "?$query"
    }

    /** One car of the garage: its overview. */
    fun car(id: String) = "garage/${arg(id)}"

    fun carService(id: String) = "garage/${arg(id)}/service"

    fun carPapers(id: String) = "garage/${arg(id)}/papers"

    fun carAccessories(id: String) = "garage/${arg(id)}/accessories"

    /** The tire sets of a car (a screen of the vehicle feature). */
    fun carTires(id: String) = "vehicles/${arg(id)}/tires"

    /** The fuel log of a car (a screen of the vehicle feature). */
    fun carEnergy(id: String) = "vehicles/${arg(id)}/fuel"

    fun room(id: String) = "rooms/${arg(id)}"

    /** The floor plan, opened on a shape, on a room or where a device stands. */
    fun floorPlan(
        shapeId: String? = null,
        roomId: String? = null,
        assetId: String? = null,
    ) = withQuery("floor-plan", "shape" to shapeId, "room" to roomId, "asset" to assetId)

    fun doc(slug: String) = "docs/${arg(slug)}"

    fun defect(id: String) = "defects/${arg(id)}"

    fun part(id: String) = "parts/${arg(id)}"

    fun contact(id: String) = "contacts/${arg(id)}"

    fun cost(id: String) = "costs/entry/${arg(id)}"

    /** The full entry form; [bookArg] is a book id or `all`, [assetId] ties the new entry to a device. */
    fun costNew(
        bookArg: String? = null,
        assetId: String? = null,
    ) = withQuery("costs/new", "book" to bookArg, "asset" to assetId)

    /** The quick entry form; [bookArg] is a book id or `all`. */
    fun costsQuick(bookArg: String? = null) = "costs/quick" + (bookArg?.let { "?book=${arg(it)}" } ?: "")

    /** Balances and settlements; [bookArg] is a book id or `all`. */
    fun costsBalances(bookArg: String? = null) = "costs/balances" + (bookArg?.let { "?book=${arg(it)}" } ?: "")

    /** The form for a new defect, optionally for a device or a room. */
    fun defectNew(
        assetId: String? = null,
        roomId: String? = null,
    ): String {
        val query = listOfNotNull(assetId?.let { "assetId=${arg(it)}" }, roomId?.let { "roomId=${arg(it)}" }).joinToString("&")
        return "defects/new" + if (query.isEmpty()) "" else "?$query"
    }

    fun insurance(id: String) = "insurance/${arg(id)}"

    fun settingsIntegration(kind: String) = "settings/integrations/${arg(kind)}"

    fun recurring(id: String) = "costs/recurring/${arg(id)}"

    /** The receipt queue; [status] is `pending`, `done` or `dismissed` (none lists everything). */
    fun costsReceipts(status: String? = null) = "costs/receipts" + (status?.let { "?status=${arg(it)}" } ?: "")

    /** The year's report of a book; [bookArg] is a book id or `all`. */
    fun costsReport(
        bookArg: String? = null,
        year: Int? = null,
    ): String {
        val query = listOfNotNull(bookArg?.let { "book=${arg(it)}" }, year?.takeIf { it > 0 }?.let { "year=$it" }).joinToString("&")
        return "costs/report" + if (query.isEmpty()) "" else "?$query"
    }

    /** Who changed what: of the whole household, or the history of one record. */
    fun activity(
        entityType: String? = null,
        entityId: String? = null,
    ) = withQuery("activity", "type" to entityType, "id" to entityId)

    fun arg(value: String): String = Uri.encode(value)

    /** [path] with the parameters that have a value; null and empty ones are left out, and no bare `?` is left behind. */
    fun withQuery(
        path: String,
        vararg params: Pair<String, String?>,
    ): String {
        val query = params.mapNotNull { (name, value) -> value?.takeIf { it.isNotEmpty() }?.let { "$name=${arg(it)}" } }.joinToString("&")
        return if (query.isEmpty()) path else "$path?$query"
    }
}
