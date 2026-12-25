package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.i18n.tr

/** Words rooms are called by, per type; a short one counts only as a whole word ("WC"), a longer one also inside another ("Badezimmer"). */
private val ROOM_WORDS =
    mapOf(
        TYPE_KITCHEN to listOf("küche", "kueche", "kitchen"),
        TYPE_BATH to listOf("bad", "wc", "badezimmer", "toilette", "dusche", "bath", "toilet", "shower"),
        TYPE_BEDROOM to listOf("schlaf", "kinderzimmer", "gästezimmer", "gaestezimmer", "bedroom", "nursery"),
        TYPE_LIVING to listOf("wohnzimmer", "wohnen", "stube", "living", "lounge"),
        TYPE_DINING to listOf("esszimmer", "essen", "dining"),
        TYPE_LAUNDRY to listOf("waschküche", "waschkueche", "waschen", "laundry", "utility"),
    )

private val ROOM_NAMES =
    mapOf(
        TYPE_KITCHEN to "icon_kitchen",
        TYPE_BATH to "m_floorplan_type_bath",
        TYPE_BEDROOM to "icon_bedroom",
        TYPE_LIVING to "icon_living",
        TYPE_DINING to "m_floorplan_type_dining",
        TYPE_LAUNDRY to "icon_laundry",
    )

private val ROOM_ICONS =
    mapOf(
        TYPE_KITCHEN to "cooking-pot",
        TYPE_BATH to "bath",
        TYPE_BEDROOM to "bed",
        TYPE_LIVING to "sofa",
        TYPE_LAUNDRY to "washing-machine",
    )

/** What devices of a kind are called; the order of the kinds is the order of the review. */
private val DEVICE_WORDS =
    mapOf(
        "refrigerator" to listOf("kühlschrank", "kuehlschrank", "kühl", "gefrier", "fridge", "refrigerator", "freezer"),
        "stove" to listOf("kochfeld", "herd", "kochherd", "induktion", "stove", "cooktop", "hob"),
        "oven" to listOf("backofen", "ofen", "steamer", "dampfgarer", "oven"),
        "dishwasher" to listOf("geschirrspüler", "geschirrspueler", "geschirrspül", "spülmaschine", "abwaschmaschine", "dishwasher"),
        "washer_dryer" to listOf("waschmaschine", "tumbler", "trockner", "waschtrockner", "washing machine", "washer", "dryer"),
        "television" to listOf("fernseher", "tv", "television"),
        "fireplace" to listOf("kamin", "cheminée", "cheminee", "schwedenofen", "fireplace"),
        "toilet" to listOf("toilette", "wc", "closomat", "klosett", "toilet"),
        "bathtub" to listOf("badewanne", "bathtub"),
        "sink" to listOf("waschbecken", "lavabo", "spülbecken", "spuelbecken", "sink"),
    )

/** Words that only contain the ones above: a wood-burning "Schwedenofen" is no oven, an "Abwaschmaschine" does no laundry. */
private val OTHER_WORDS =
    mapOf(
        "oven" to DEVICE_WORDS.getValue("fireplace"),
        "washer_dryer" to DEVICE_WORDS.getValue("dishwasher") + listOf("haartrockner", "hair dryer", "hairdryer"),
    )

/** What of a scan can become a device; the rest is furniture and is only drawn. */
internal val DEVICE_KINDS: Set<String> = DEVICE_WORDS.keys

/** The kinds "create all" makes devices of: basins and tubs only when the person says so. */
internal val APPLIANCE_KINDS: Set<String> = DEVICE_KINDS - setOf("bathtub", "sink")

private const val INSIDE = 5

/** The text in small letters with a space around every word, so a whole word can be looked for. */
private fun wordsOf(text: String): String = " " + text.lowercase().map { if (it.isLetterOrDigit()) it else ' ' }.joinToString("") + " "

private fun mentions(
    text: String,
    word: String,
): Boolean = if (word.length < INSIDE) text.contains(" $word ") else text.contains(word)

private fun isOfKind(
    asset: Asset,
    kind: String,
): Boolean {
    val text = wordsOf(listOfNotNull(asset.name, asset.category, asset.model).joinToString(" "))
    return DEVICE_WORDS.getValue(kind).any { mentions(text, it) } && OTHER_WORDS[kind].orEmpty().none { mentions(text, it) }
}

/** The name for a room of [type] that is not in the household yet; empty when nothing says what it is. */
internal fun roomNameFor(type: String?): String = type?.let { ROOM_NAMES[it] }?.let { tr(it) }.orEmpty()

internal fun roomIconFor(type: String?): String? = ROOM_ICONS[type]

/**
 * The room a recording most likely is, among [rooms] that are not in [taken]: one whose name fits what the scanner saw, first one that
 * is on no plan yet ([onPlan]), then one that is (it was scanned again).
 */
internal fun suggestRoom(
    type: String?,
    rooms: List<Room>,
    onPlan: Set<String>,
    taken: Set<String>,
): Room? {
    val words = ROOM_WORDS[type] ?: return null
    // "Waschküche" has "küche" in it and is none
    val not = if (type == TYPE_KITCHEN) ROOM_WORDS.getValue(TYPE_LAUNDRY) else emptyList()
    val fitting =
        rooms.filter { room ->
            val name = wordsOf(room.name)
            room.id !in taken && words.any { mentions(name, it) } && not.none { mentions(name, it) }
        }
    return fitting.firstOrNull { it.id !in onPlan } ?: fitting.firstOrNull()
}

/**
 * For each kind in [kinds] (one entry per thing the scanner saw) the device of the household it most likely is, or null: its name, category or
 * model says so, and it is in [roomId] or in no room yet. No device is given twice, and none of [taken].
 */
internal fun matchDevices(
    kinds: List<String>,
    assets: List<Asset>,
    roomId: String?,
    taken: Set<String>,
): List<Asset?> {
    val left = assets.filter { it.id !in taken && it.kind != "vehicle" && it.kind != "plant" && it.archivedAt == null }.toMutableList()
    val found = arrayOfNulls<Asset>(kinds.size)
    listOf<(Asset) -> Boolean>({ roomId != null && it.roomId == roomId }, { it.roomId == null }).forEach { near ->
        kinds.forEachIndexed { index, kind ->
            if (found[index] != null || kind !in DEVICE_KINDS) return@forEachIndexed
            val asset = left.firstOrNull { near(it) && isOfKind(it, kind) } ?: return@forEachIndexed
            left.remove(asset)
            found[index] = asset
        }
    }
    return found.toList()
}

/** "Kühlschrank": what the scanner saw. */
internal fun thingLabel(kind: String): String =
    when (kind) {
        "refrigerator" -> tr("floorplan_object_refrigerator")
        "stove" -> tr("floorplan_object_stove")
        "oven" -> tr("floorplan_object_oven")
        "dishwasher" -> tr("floorplan_object_dishwasher")
        "washer_dryer" -> tr("floorplan_object_washer_dryer")
        "television" -> tr("floorplan_object_television")
        "fireplace" -> tr("floorplan_object_fireplace")
        "toilet" -> tr("floorplan_object_toilet")
        "bathtub" -> tr("floorplan_object_bathtub")
        "sink" -> tr("floorplan_object_sink")
        else -> tr("floorplan_object_other")
    }

/** The name a new device gets: the scanner cannot tell a washing machine from a dryer, so that one starts with the more common. */
internal fun newDeviceName(kind: String): String = if (kind == "washer_dryer") tr("m_floorplan_washer") else thingLabel(kind)
