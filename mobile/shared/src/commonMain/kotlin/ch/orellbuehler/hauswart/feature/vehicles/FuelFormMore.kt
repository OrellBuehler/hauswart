package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.i18n.tr

/** The fields of the fill form that sit in the closed section; amount, quantity, odometer, full tank and date stay outside. */
val FUEL_MORE_FIELDS: Set<String> =
    setOf("bookId", "unit", "station", "missedPrevious", "notes", "paidByUserId", "currency", "splitMode", "shares")

/**
 * How many fields of the closed section hold something other than their default. [blank] is the form a new fill starts with
 * (the vehicle's usual unit, the household's currency, the person as payer, the vehicle's book and its split); the book only counts
 * while it is offered ([showBook]) and the split only for a new fill, an existing one keeps the split of its cost entry.
 */
fun fuelMoreFilled(
    form: FuelForm,
    blank: FuelForm,
    showBook: Boolean,
    editing: Boolean,
): Int =
    countFilled(
        showBook && form.bookId != blank.bookId,
        form.unit != blank.unit,
        form.station.isNotBlank(),
        form.missedPrevious,
        form.notes.isNotBlank(),
        form.paidByUserId != blank.paidByUserId,
        form.currency != blank.currency,
        !editing && form.splitMode != blank.splitMode,
    )

/**
 * The defaults inside the section that decide who bears the cost: "Bezahlt von dir, nach Eigentum geteilt". A free fill makes
 * no cost entry, so it has neither. [payerName] is the name of the payer, null for nobody; [meId] the person using the app.
 */
fun fuelMoreSummary(
    form: FuelForm,
    meId: String?,
    payerName: String?,
    editing: Boolean,
    free: Boolean,
): String {
    if (free) return tr("fuel_more_free")
    val paid =
        when {
            form.paidByUserId.isEmpty() -> tr("fuel_more_paid_nobody")
            form.paidByUserId == meId -> tr("fuel_more_paid_you")
            else -> tr("fuel_more_paid_by", "name" to (payerName ?: form.paidByUserId))
        }
    if (editing) return paid
    val split = if (form.splitMode in FUEL_SPLIT_MODES) tr("fuel_more_split_${form.splitMode}") else form.splitMode
    return "$paid, $split"
}

private val FUEL_SPLIT_MODES = listOf("ownership", "equal", "custom", "none")
