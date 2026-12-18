package ch.orellbuehler.hauswart.feature.parts

import ch.orellbuehler.hauswart.core.countFilled

/** The fields of the part form that sit in the closed section; the name, the stock and the minimum stock stay outside. */
val PART_MORE_FIELDS: Set<String> =
    setOf(
        "partNumber",
        "supplier",
        "shopUrl",
        "unitPriceMinor",
        "currency",
        "reorderQty",
        "leadTimeDays",
        "notes",
    )

/** How many fields of the closed section hold something other than their default (the reorder quantity 1, the lead time 14 days). */
fun partMoreFilled(form: PartForm): Int =
    countFilled(
        form.partNumber.isNotBlank(),
        form.supplier.isNotBlank(),
        form.shopUrl.isNotBlank(),
        form.price.isNotBlank(),
        form.reorderQty.trim() != "1",
        form.leadTimeDays.trim() != "14",
        form.notes.isNotBlank(),
    )
