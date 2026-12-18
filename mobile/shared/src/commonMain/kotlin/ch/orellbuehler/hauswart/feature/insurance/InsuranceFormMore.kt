package ch.orellbuehler.hauswart.feature.insurance

import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.i18n.tr

/** The fields of the policy form that sit in the closed section; the title, the type, the premium, its period and the term stay outside. */
val INSURANCE_MORE_FIELDS: Set<String> =
    setOf(
        "policyNumber",
        "insurerContactId",
        "assetIds",
        "currency",
        "deductibleMinor",
        "renewal",
        "cancellationNoticeMonths",
        "assistancePhone",
        "showOnEmergency",
        "notes",
    )

/** How many fields of the closed section hold something other than their default ([householdCurrency] is the default currency, a renewal other than "auto" counts). */
fun insuranceMoreFilled(
    form: PolicyForm,
    householdCurrency: String,
): Int =
    countFilled(
        form.policyNumber.isNotBlank(),
        form.insurerContactId.isNotEmpty(),
        form.assetIds.isNotEmpty(),
        form.currency != householdCurrency,
        form.deductible.isNotBlank(),
        form.renewal != "auto",
        form.noticeMonths.isNotBlank(),
        form.assistancePhone.isNotBlank(),
        form.showOnEmergency,
        form.notes.isNotBlank(),
    )

/**
 * What the closed section says about the policy's end: "Verlängert sich automatisch, Kündigungsfrist 3 Monate" or "Läuft aus".
 * The notice period counts only for a policy that renews.
 */
fun insuranceMoreSummary(form: PolicyForm): String {
    val renewal = insuranceRenewalLabel(form.renewal)
    val months = form.noticeMonths.trim().toIntOrNull()
    return if (form.renewal == "auto" && months != null) {
        renewal + ", " + tr("insurance_more_notice_summary", "months" to months)
    } else {
        renewal
    }
}
