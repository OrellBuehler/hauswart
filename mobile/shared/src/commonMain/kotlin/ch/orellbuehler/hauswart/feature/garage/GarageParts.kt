package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.feature.inventory.assetKindLabel
import ch.orellbuehler.hauswart.i18n.tr

/** An electric vehicle has a battery, every other one (hybrids included) a tank. */
fun hasBattery(fuelType: String?): Boolean = fuelType == "electric"

fun garagePartLabel(
    part: String,
    fuelType: String?,
): String =
    when (part) {
        "tires" -> tr("garage_part_tires")
        "service" -> tr("garage_part_service")
        "energy" -> tr(if (hasBattery(fuelType)) "garage_part_energy_battery" else "garage_part_energy_tank")
        "papers" -> tr("garage_part_papers")
        "accessories" -> tr("garage_part_accessories")
        else -> tr("garage_part_overview")
    }

private fun byName(
    a: Asset,
    b: Asset,
): Int = a.name.lowercase().compareTo(b.name.lowercase())

/** The accessories the screen lists, by name: the archived ones only when asked for. */
fun listedAccessories(
    accessories: List<Asset>,
    showArchived: Boolean,
): List<Asset> = accessories.filter { showArchived || it.archivedAt == null }.sortedWith(::byName)

/**
 * What "link existing" offers for a car: the household's assets that are not vehicles, not archived and not linked to
 * this car yet. One that belongs to another car is offered too (choosing it moves it).
 */
fun linkCandidates(
    assets: List<Asset>,
    vehicleId: String,
): List<Asset> = assets.filter { it.kind != "vehicle" && it.archivedAt == null && it.parentAssetId != vehicleId }.sortedWith(::byName)

/** The second line of a candidate: its kind (not for a plain device), make and model, and the car it belongs to now. */
fun candidateDetail(asset: Asset): String =
    listOfNotNull(
        if (asset.kind == "device") null else assetKindLabel(asset.kind),
        listOfNotNull(asset.manufacturer, asset.model).filter { it.isNotBlank() }.joinToString(" ").ifEmpty { null },
        if (asset.parentAssetId != null) tr("garage_accessory_belongs_to", "name" to (asset.parentAssetName ?: "")) else null,
    ).joinToString(" · ")

/** The cars the asset form's "belongs to vehicle" picker offers: the ones that are not archived and the car the asset belongs to now. */
fun vehicleChoices(
    vehicles: List<Asset>,
    currentId: String?,
    currentName: String?,
    exceptId: String? = null,
): List<Pair<String, String>> {
    val choices =
        vehicles
            .filter { it.id != exceptId && (it.archivedAt == null || it.id == currentId) }
            .sortedWith(::byName)
            .map { it.id to if (it.archivedAt == null) it.name else tr("asset_parent_archived_option", "name" to it.name) }
    if (currentId != null && choices.none { it.first == currentId }) {
        return choices + (currentId to (currentName ?: tr("asset_kind_vehicle")))
    }
    return choices
}

private val HELD_KEYS =
    mapOf(
        "saved details" to "asset_kind_held_details",
        "odometer readings" to "asset_kind_held_readings",
        "tire sets" to "asset_kind_held_tire_sets",
        "accessories" to "asset_kind_held_accessories",
        "3D model" to "m_asset_kind_held_model",
    )

private val KIND_REFUSAL = Regex("^Remove the vehicle's (.+) before changing its kind$")

/** The server's English refusal of a kind change worded in the app's language; the generic sentence when it is not recognised. */
fun vehicleKindError(message: String): String {
    val held = KIND_REFUSAL.matchEntire(message.trim())?.groupValues?.get(1)
    val words = held?.split(", ", " and ")?.mapNotNull { part -> HELD_KEYS[part.trim()]?.let { tr(it) } }.orEmpty()
    if (words.isEmpty()) return tr("asset_error_kind_generic")
    val what =
        if (words.size == 1) words.first() else words.dropLast(1).joinToString(", ") + " " + tr("m_list_and") + " " + words.last()
    return tr("asset_error_kind_held", "what" to what)
}
