package ch.orellbuehler.hauswart.feature.contacts

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Contact
import ch.orellbuehler.hauswart.api.generated.ContactDetail
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of the contacts keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`):
 *
 * - `contacts.all`: every contact, as `GET /contacts` answers. The list screen filters, searches and groups it itself, and the dialog
 *   of a task's completion and the forms that choose a person read the same list.
 * - `contacts.detail.<id>`: a contact with the devices it is linked to (`GET /contacts/{id}`).
 */
internal object ContactKeys : KeyGroup() {
    val ALL = key("contacts.all", ListSerializer(Contact.serializer()))
    val DETAIL = family("contacts.detail.", ContactDetail.serializer())
}

internal val CONTACTS_SERIALIZER = ContactKeys.ALL.serializer

internal fun contactDetailKey(id: String) = ContactKeys.DETAIL.of(id)

/** Every contact. */
internal suspend fun fetchAllContacts(app: HauswartApp): List<Contact> =
    fetchAll { cursor ->
        val page = app.api.contacts.contactsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

internal suspend fun OfflineReads.contacts(app: HauswartApp): List<Contact> = read(ContactKeys.ALL) { fetchAllContacts(app) }

internal suspend fun OfflineReads.contactDetail(
    app: HauswartApp,
    id: String,
): ContactDetail = read(contactDetailKey(id)) { app.api.contacts.contactsGet(id) }

/**
 * What a contact looked like in the list when its details were fetched: the whole row (every edit moves `updatedAt`). **What the row
 * cannot show:** the devices the contact is linked to (a link is a row of its own). Those are seen by the person's own writes
 * ([ch.orellbuehler.hauswart.offline.Replica.invalidate]), by "Jetzt abgleichen" and by the rolling revalidation of [CONTACT_QUOTA]
 * contacts in every full pass.
 */
internal fun contactStamp(contact: Contact): String = OfflineCache.hashOf(ApiHttp.JSON.encodeToString(Contact.serializer(), contact))

/** How many contacts a full pass fetches again although their row did not change: a link to a device is at most (contacts / this) full passes old. */
internal const val CONTACT_QUOTA = 3

/** The whole list (one request, more for over 200 contacts), then the detail of each contact whose row changed and a quota of the others. */
internal val CONTACTS_SOURCE =
    ReplicaSource("contacts", setOf("contacts"), keysOf(ContactKeys.ALL, ContactKeys.DETAIL)) {
        val contacts = fetchAllContacts(app)
        keep(ContactKeys.ALL, contacts)
        val wanted = contacts.map { Detail(it.id, contactStamp(it), if (it.emergency) 0 else 1, rolling = true) }
        details("contacts", wanted, minOf(rollingQuota(), CONTACT_QUOTA)) { id ->
            keep(contactDetailKey(id), app.api.contacts.contactsGet(id))
        }
    }
