package ch.orellbuehler.hauswart.feature.applink

/**
 * Where a link of the server points, as both apps understand it: a [kind] (one of the `LINK_*`
 * constants) and, for a single entry, its [id] (the slug for a documentation page). The apps turn
 * it into their own route; a list or section has no id. [part] is the part of a car (`tires`, `service`, `energy`,
 * `papers`, `accessories`) that `/assets/<id>?part=...` asks for: an asset that is a vehicle opens that part, any
 * other asset ignores it.
 */
data class AppLink(
    val kind: String,
    val id: String?,
    val part: String? = null,
)

const val LINK_HOME = "home"
const val LINK_TASKS = "tasks"
const val LINK_TASK = "task"
const val LINK_APPOINTMENTS = "appointments"
const val LINK_APPOINTMENT = "appointment"
const val LINK_INVENTORY = "inventory"
const val LINK_ASSET = "asset"
const val LINK_GARAGE = "garage"
const val LINK_CAR = "car"
const val LINK_CAR_TIRES = "car_tires"
const val LINK_CAR_SERVICE = "car_service"
const val LINK_CAR_ENERGY = "car_energy"
const val LINK_CAR_PAPERS = "car_papers"
const val LINK_CAR_ACCESSORIES = "car_accessories"
const val LINK_ROOMS = "rooms"
const val LINK_ROOM = "room"

/** The floor plan; the id, when there is one, is the room of it (a shape) to open. */
const val LINK_FLOOR_PLAN = "floor_plan"
const val LINK_PLANTS = "plants"
const val LINK_DOCS = "docs"
const val LINK_DOC = "doc"
const val LINK_DOCUMENTS = "documents"
const val LINK_DEFECTS = "defects"
const val LINK_DEFECT = "defect"
const val LINK_PARTS = "parts"
const val LINK_PART = "part"
const val LINK_CONTACTS = "contacts"
const val LINK_CONTACT = "contact"
const val LINK_EMERGENCY = "emergency"
const val LINK_WARRANTIES = "warranties"
const val LINK_INSURANCE = "insurance"
const val LINK_POLICY = "policy"
const val LINK_COSTS = "costs"
const val LINK_COST = "cost"

/** The receipt queue, the budgets and the forecast, pages of their own under `/costs`. */
const val LINK_RECEIPTS = "receipts"
const val LINK_BUDGETS = "budgets"
const val LINK_FORECAST = "forecast"
const val LINK_RECURRING = "recurring_cost"
const val LINK_NOTIFICATIONS = "notifications"
const val LINK_SEARCH = "search"
const val LINK_SETTINGS = "settings"

/** The screen "Noch nicht gesendet": what waits in the outbox. No address of the web app leads here; a hint on a task points at it. */
const val LINK_OUTBOX = "outbox"

/** The sections of `/costs/<x>` that are pages of their own, not an entry with that id; the apps open the costs for them. */
private val costSections = setOf("balances", "inbox", "new", "quick", "recurring")

/** The sections of `/costs/<x>` that have a screen of their own in the apps. */
private val costScreens = mapOf("budgets" to LINK_BUDGETS, "forecast" to LINK_FORECAST, "receipts" to LINK_RECEIPTS)

private val sections =
    mapOf(
        "tasks" to LINK_TASKS,
        "appointments" to LINK_APPOINTMENTS,
        "inventory" to LINK_INVENTORY,
        "garage" to LINK_GARAGE,
        "rooms" to LINK_ROOMS,
        "plants" to LINK_PLANTS,
        "docs" to LINK_DOCS,
        "documents" to LINK_DOCUMENTS,
        "defects" to LINK_DEFECTS,
        "parts" to LINK_PARTS,
        "contacts" to LINK_CONTACTS,
        "emergency" to LINK_EMERGENCY,
        "warranties" to LINK_WARRANTIES,
        "insurance" to LINK_INSURANCE,
        "costs" to LINK_COSTS,
        "notifications" to LINK_NOTIFICATIONS,
        "search" to LINK_SEARCH,
        "settings" to LINK_SETTINGS,
    )

private val entries =
    mapOf(
        "tasks" to LINK_TASK,
        "appointments" to LINK_APPOINTMENT,
        "assets" to LINK_ASSET,
        "garage" to LINK_CAR,
        "rooms" to LINK_ROOM,
        "docs" to LINK_DOC,
        "defects" to LINK_DEFECT,
        "parts" to LINK_PART,
        "contacts" to LINK_CONTACT,
        "insurance" to LINK_POLICY,
        "costs" to LINK_COST,
    )

/**
 * The [AppLink] a path of the web app (`/tasks/<id>`, `/defects/<id>`, `/assets/<id>`, `/parts/<id>`,
 * `/appointments/<id>`, `/costs/<id>`, `/docs/<slug>`, `/garage/<id>?part=tires`, ...) stands for: the `url` of a notification or
 * a search hit. A query string or fragment is ignored (but for the `part` of a garage or asset link), a path the app does not know, another origin
 * and anything that is not a path give null.
 */
fun routeForUrl(url: String?): AppLink? {
    val text = url?.trim().orEmpty()
    if (!text.startsWith("/") || text.startsWith("//") || text.contains('\\')) return null
    val path = text.substringBefore('#').substringBefore('?')
    val parts = path.split('/').filter { it.isNotEmpty() }.map { decodePathSegment(it) ?: return null }
    if (parts.isEmpty()) return AppLink(LINK_HOME, null)
    val first = parts[0]
    val second = parts.getOrNull(1)
    if (second == null || second == "new") return sections[first]?.let { AppLink(it, null) }
    if (first == "costs" && second == "recurring") parts.getOrNull(2)?.let { if (it != "new") return AppLink(LINK_RECURRING, it) }
    if (first == "costs" && second in costSections) return AppLink(LINK_COSTS, null)
    if (first == "costs") costScreens[second]?.let { return AppLink(it, null) }
    if (first == "inventory") return AppLink(LINK_INVENTORY, null)
    val query = text.substringBefore('#').substringAfter('?', "")
    if (first == "rooms" && second == "plan") return AppLink(LINK_FLOOR_PLAN, valueOf(query, "room"))
    val kind = entries[first] ?: return null
    if (kind == LINK_CAR) return AppLink(carKind(partOf(query)), second)
    if (kind == LINK_ASSET) return AppLink(kind, second, partOf(query))
    return AppLink(kind, second)
}

private val carParts = setOf("tires", "service", "energy", "papers", "accessories")

/** The value of [name] in a query string, decoded; null when it is missing or empty. */
private fun valueOf(
    query: String,
    name: String,
): String? =
    query
        .split('&')
        .firstOrNull { it.startsWith("$name=") }
        ?.removePrefix("$name=")
        ?.let(::decodePathSegment)
        ?.ifEmpty { null }

/** The part a query string names (`part=tires`); null for none or one the app does not know. */
private fun partOf(query: String): String? =
    query
        .split('&')
        .firstOrNull { it.startsWith("part=") }
        ?.removePrefix("part=")
        ?.takeIf { it in carParts }

/** The link kind of `/garage/<id>?part=tires`: the part's own kind, or the car for a missing or unknown part. */
private fun carKind(part: String?): String =
    when (part) {
        "tires" -> LINK_CAR_TIRES
        "service" -> LINK_CAR_SERVICE
        "energy" -> LINK_CAR_ENERGY
        "papers" -> LINK_CAR_PAPERS
        "accessories" -> LINK_CAR_ACCESSORIES
        else -> LINK_CAR
    }

private fun decodePathSegment(segment: String): String? {
    if ('%' !in segment) return segment
    val bytes = ArrayList<Byte>()
    var i = 0
    while (i < segment.length) {
        val c = segment[i]
        if (c == '%') {
            val code = segment.substring(i + 1, minOf(i + 3, segment.length)).takeIf { it.length == 2 }?.toIntOrNull(16) ?: return null
            bytes += code.toByte()
            i += 3
        } else {
            bytes += c.toString().encodeToByteArray().toList()
            i++
        }
    }
    return bytes.toByteArray().decodeToString()
}
