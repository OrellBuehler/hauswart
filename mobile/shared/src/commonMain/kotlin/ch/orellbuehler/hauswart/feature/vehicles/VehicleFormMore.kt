package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.i18n.tr

/** The fields of the vehicle details form that sit in the closed section; the plate and the fuel type stay outside. */
val VEHICLE_MORE_FIELDS: Set<String> =
    setOf(
        "firstRegistration",
        "vin",
        "registrationNumber",
        "tireSizeSummer",
        "tireSizeWinter",
        "location",
        "odometerUnit",
        "costBookId",
        "notes",
    )

/** How many fields of the closed section hold something other than their default (the unit counts when it is not "km"). */
fun vehicleMoreFilled(form: VehicleForm): Int =
    countFilled(
        form.firstRegistration.isNotEmpty(),
        form.vin.isNotBlank(),
        form.registrationNumber.isNotBlank(),
        form.tireSizeSummer.isNotBlank(),
        form.tireSizeWinter.isNotBlank(),
        form.location.isNotBlank(),
        form.odometerUnit != "km",
        form.costBookId.isNotEmpty(),
        form.notes.isNotBlank(),
    )

/**
 * What the closed section changes about the vehicle beyond its fields: a cost book other than the default ([bookName] is its
 * name) takes the fuel fills. Empty when none is chosen.
 */
fun vehicleMoreSummary(
    form: VehicleForm,
    bookName: String?,
): String = if (form.costBookId.isNotEmpty() && !bookName.isNullOrBlank()) tr("vehicle_more_book_summary", "name" to bookName) else ""
