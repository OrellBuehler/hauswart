package ch.orellbuehler.hauswart.feature.insurance

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.InsurancePoliciesCreateRequest
import ch.orellbuehler.hauswart.api.generated.InsurancePolicy
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.sendOrQueue

/*
 * The one action of the insurance that is kept on the device without a server and sent when it answers again: a new policy
 * (`POST /insurance-policies`, one request; the server makes the cancellation reminder itself). It names the list as
 * `insurance/new`, which the list shows as a row of its own. Editing, archiving and deleting stay online-only.
 *
 * Dates: the form always fills `startDate` (it starts with the household's day), `endDate` is what the person typed; nothing is
 * left to the server's today.
 */

internal const val INSURANCE_NEW = "insurance/new"

/** `POST /insurance-policies`: sent, or kept on the device. */
internal suspend fun newPolicyDelivery(
    app: HauswartApp,
    body: InsurancePoliciesCreateRequest,
): Delivery<InsurancePolicy> {
    val request =
        requestOf(
            "/api/v1/insurance-policies",
            InsurancePoliciesCreateRequest.serializer(),
            body,
            listOf("insurance", "tasks"),
            OutboxLabel("m_outbox_label_policy_new", mapOf("title" to body.title)),
            INSURANCE_NEW,
        )
    return sendOrQueue(app, request, InsurancePolicy.serializer()) { app.api.insurance.insurancePoliciesCreate(body) }
}
