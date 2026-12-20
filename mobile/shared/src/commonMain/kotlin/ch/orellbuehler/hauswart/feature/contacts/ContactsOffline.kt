package ch.orellbuehler.hauswart.feature.contacts

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Contact
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens that offer a contact keep for reading without a connection (see `offline/Replica.kt`). The contact screens
 * themselves are not converted yet; only the whole list that the dialog of a task's completion offers is here.
 */
internal object ContactKeys : KeyGroup() {
    val ALL = key("contacts.all", ListSerializer(Contact.serializer()))
}

internal val CONTACTS_SERIALIZER = ContactKeys.ALL.serializer

/** Every contact. */
internal suspend fun fetchAllContacts(app: HauswartApp): List<Contact> =
    fetchAll { cursor ->
        val page = app.api.contacts.contactsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

internal val CONTACTS_SOURCE =
    ReplicaSource("contacts", setOf("contacts"), keysOf(ContactKeys.ALL)) {
        keep(ContactKeys.ALL, fetchAllContacts(app))
    }
