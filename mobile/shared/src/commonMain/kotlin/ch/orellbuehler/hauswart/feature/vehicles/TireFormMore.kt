package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.core.countFilled

/** The fields of the tire set form that sit in the closed section; the season, the brand and the size stay outside. */
val TIRE_MORE_FIELDS: Set<String> =
    setOf(
        "model",
        "dot",
        "treadDepthMm",
        "treadMeasuredOn",
        "storageLocation",
        "storageContactId",
        "purchasedOn",
        "notes",
    )

/** How many fields of the closed section hold something; the first tread depth is asked only when the set is new ([editing] false). */
fun tireMoreFilled(
    form: TireSetForm,
    editing: Boolean,
): Int =
    countFilled(
        form.model.isNotBlank(),
        form.dot.isNotBlank(),
        !editing && form.treadDepth.isNotBlank(),
        form.storageLocation.isNotBlank(),
        form.storageContactId.isNotEmpty(),
        form.purchasedOn.isNotEmpty(),
        form.notes.isNotBlank(),
    )
