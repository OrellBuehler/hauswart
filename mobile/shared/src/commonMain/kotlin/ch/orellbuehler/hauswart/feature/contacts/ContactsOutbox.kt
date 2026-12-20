package ch.orellbuehler.hauswart.feature.contacts

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Contact
import ch.orellbuehler.hauswart.api.generated.ContactsCreateRequest
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.sendOrQueue

/*
 * The one action of the contacts that is kept on the device without a server and sent when it answers again: a new contact
 * (`POST /contacts`, one request). It names the list as `contacts/new`, which the list shows as a row of its own. Editing and
 * deleting a contact stay online-only. The request has no date.
 */

internal const val CONTACTS_NEW = "contacts/new"

/** `POST /contacts`: sent, or kept on the device. */
internal suspend fun newContactDelivery(
    app: HauswartApp,
    body: ContactsCreateRequest,
    key: String? = null,
): Delivery<Contact> {
    val request =
        requestOf(
            "/api/v1/contacts",
            ContactsCreateRequest.serializer(),
            body,
            listOf("contacts"),
            OutboxLabel("m_outbox_label_contact_new", mapOf("name" to body.name)),
            CONTACTS_NEW,
            key,
        )
    return sendOrQueue(app, request, Contact.serializer()) { app.api.contacts.contactsCreate(body) }
}
