package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequest

/*
 * An entry that was booked by an attempt whose answer never came, and then changed while it waited, is answered with 200 when it is sent
 * again: the server compares amount, currency, category, title, book and date, and payers, split and conversion only as far as the
 * request names them. A request that names none of them means "nobody paid", "everybody bears it" and "not converted", and the entry the
 * server has may still be the first version. These functions say what has to change on it.
 */

/** The household currency is needed only to clear a conversion, and only an entry that has one can lose it. */
internal fun replayNeedsHousehold(saved: CostEntry): Boolean = saved.convertedAmountMinor != null

/** An equal split that names nobody is everybody of the book, which the entry may not be: the people of the book are needed to say. */
internal fun replayNeedsPeople(
    request: CostsCreateRequest,
    saved: CostEntry,
): Boolean =
    request.splitMode == "equal" &&
        saved.splitMode == "equal" &&
        request.participantIds == null &&
        request.outsideParticipantIds == null

/**
 * The update that brings [saved], the entry the server answered the repeat with, in line with what [request] says about conversion,
 * payers and split where it names nothing; null when it cannot be said safely (the household currency or the people of the book are
 * missing where they are needed, or somebody bears the entry who is not among [everybody]), so that the caller does not guess.
 * What the request does name was compared by the server and needs no change. Notes, payee and the like are not part of this.
 */
internal fun replayFix(
    request: CostsCreateRequest,
    saved: CostEntry,
    household: String?,
    everybody: Set<String>?,
): CostsUpdateRequest? {
    var conversion = ConversionPatch()
    if (replayNeedsHousehold(saved)) {
        val home = household ?: return null
        val wanted = ConversionRequest(request.exchangeRate, request.convertedAmountMinor)
        val before =
            SavedConversion(saved.currency, saved.amountMinor, saved.exchangeRate, saved.convertedAmountMinor, saved.convertedCurrency)
        conversion = conversionPatch(wanted, request.currency ?: saved.currency, request.amountMinor, before, home)
    }
    val namesPayer = request.payers != null || request.paidByParticipantId != null || request.paidByUserId != null
    val payer: Patch<String> = if (!namesPayer && payersOf(saved).isNotEmpty()) Patch.of(null) else Patch.Keep
    var mode: String? = null
    if (replayNeedsPeople(request, saved)) {
        val all = everybody ?: return null
        val bearing = bearersOf(saved).map { it.personId }.toSet()
        when {
            all.all { it in bearing } -> Unit
            bearing.all { it in all } -> mode = "equal"
            else -> return null
        }
    }
    return CostsUpdateRequest(
        paidByUserId = payer,
        exchangeRate = conversion.exchangeRate,
        convertedAmountMinor = conversion.convertedAmountMinor,
        splitMode = mode,
    )
}
