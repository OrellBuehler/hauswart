package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.i18n.tr

private val PLANT_MORE = setOf("species", "light", "waterNotes", "summerEveryDays")
private val DEVICE_MORE = setOf("manufacturer", "model", "serialNumber", "barcode", "installedDate")
private val PURCHASE_MORE =
    setOf("purchaseDate", "warrantyUntil", "warrantyExtendedUntil", "expectedLifeYears", "replacementCostMinor")
private val COMMON_MORE = setOf("kind", "parentAssetId", "notes")

/**
 * The fields of the asset form that sit in the closed section, by what the asset is. A device asks for its name, category and
 * room; a plant for its name, room and the watering plan; a vehicle for its name, make and model.
 */
fun assetMoreFields(kind: String): Set<String> =
    when (kind) {
        "plant" -> COMMON_MORE + PLANT_MORE
        "vehicle" -> COMMON_MORE + setOf("category") + PURCHASE_MORE
        else -> COMMON_MORE + DEVICE_MORE + PURCHASE_MORE
    }

/**
 * How many fields of the closed section hold something other than their default. [kindFixed]: the entry point decided what the
 * asset is (a new plant, a new vehicle), so the kind is not asked for and does not count.
 */
fun assetMoreFilled(
    form: AssetForm,
    kindFixed: Boolean,
    isNew: Boolean,
): Int {
    val plant = form.kind == "plant"
    val vehicle = form.kind == "vehicle"
    return countFilled(
        !kindFixed && form.kind != "device",
        !vehicle && form.parentAssetId.isNotEmpty(),
        vehicle && form.category.isNotBlank(),
        plant && form.species.isNotBlank(),
        plant && form.light.isNotBlank(),
        plant && form.waterNotes.isNotBlank(),
        plant && isNew && form.makePlan && form.seasonal,
        !plant && !vehicle && form.manufacturer.isNotBlank(),
        !plant && !vehicle && form.model.isNotBlank(),
        !plant && !vehicle && form.serialNumber.isNotBlank(),
        !plant && !vehicle && form.barcode.isNotBlank(),
        !plant && !vehicle && form.installedDate.isNotEmpty(),
        !plant && form.purchaseDate.isNotEmpty(),
        !plant && form.warrantyUntil.isNotEmpty(),
        !plant && form.warrantyExtendedUntil.isNotEmpty(),
        !plant && form.expectedLifeYears.isNotBlank(),
        !plant && form.replacementCost.isNotBlank(),
        form.notes.isNotBlank(),
        form.showOnEmergency,
    )
}

/**
 * What the closed section changes about the asset beyond its fields: what it is when that is not a device, and a plant that
 * is watered more often in summer. Empty when it holds nothing of the sort.
 */
fun assetMoreSummary(
    form: AssetForm,
    kindFixed: Boolean,
    isNew: Boolean,
): String =
    listOfNotNull(
        if (!kindFixed && form.kind != "device") tr("asset_more_kind_summary", "kind" to assetKindLabel(form.kind)) else null,
        if (form.kind == "plant" && isNew && form.makePlan && form.seasonal) {
            tr("asset_more_season_summary", "days" to form.summerEveryDays.trim())
        } else {
            null
        },
    ).joinToString(" · ")
