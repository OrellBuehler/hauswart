package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.core.countFilled

/** The fields of the service entry form that sit in the closed section; the title and the date stay outside. */
val SERVICE_MORE_FIELDS: Set<String> =
    setOf(
        "kind",
        "descriptionMd",
        "contactId",
        "costMinor",
        "currency",
        "resolvedNoteIds",
    )

/** How many fields of the closed section hold something other than their default (the kind counts when it is not "maintenance"). */
fun serviceMoreFilled(form: ServiceForm): Int =
    countFilled(
        form.kind != "maintenance",
        form.details.isNotBlank(),
        form.contactId.isNotEmpty(),
        form.cost.isNotBlank(),
        form.resolvedNoteIds.isNotEmpty(),
    )
