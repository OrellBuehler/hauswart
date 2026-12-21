package ch.orellbuehler.hauswart.feature.contacts

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.Contact
import ch.orellbuehler.hauswart.api.generated.ContactDetail
import ch.orellbuehler.hauswart.api.generated.ContactsCreateRequest
import ch.orellbuehler.hauswart.api.generated.ContactsUpdateRequest
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.feature.contactsync.PHONE_ACCESS_DENIED
import ch.orellbuehler.hauswart.feature.contactsync.PHONE_ACCESS_UNKNOWN
import ch.orellbuehler.hauswart.feature.contactsync.PhoneContactPrefs
import ch.orellbuehler.hauswart.feature.contactsync.TOPIC_CONTACT_SYNC
import ch.orellbuehler.hauswart.feature.contactsync.canBeOnPhone
import ch.orellbuehler.hauswart.feature.outbox.PendingGroup
import ch.orellbuehler.hauswart.feature.outbox.discardPending
import ch.orellbuehler.hauswart.feature.outbox.pendingGroupOf
import ch.orellbuehler.hauswart.feature.outbox.retryPending
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import kotlinx.coroutines.launch

val CONTACT_KINDS: List<String> = Contact.KIND_VALUES

fun contactKindLabel(kind: String): String = tr("contact_kind_$kind")

data class ContactGroup(
    val kind: String,
    val title: String,
    val contacts: List<Contact>,
)

data class ContactsListState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val query: String = "",
    val emergencyOnly: Boolean = false,
    /** Every contact that matches the filters, grouped by kind in the order of [CONTACT_KINDS]. */
    val groups: List<ContactGroup> = emptyList(),
    val total: Int = 0,
    val actionError: UiError? = null,
    /** "Offline. Stand: ..." while the list is the copy on the device, else null. */
    val offlineText: String? = null,
    /** New contacts that wait in the outbox: shown above the list; they cannot be opened until they are sent. */
    val pending: PendingGroup = PendingGroup(),
) {
    val filtered: Boolean get() = query.isNotBlank() || emergencyOnly

    /** The empty state is shown (with the offline note and the waiting rows above it): no contact is listed and none waits for a send. */
    val showEmpty: Boolean get() = total == 0 && pending.rows.isEmpty()

    /** How many contacts match the filters. */
    val shown: Int get() = groups.sumOf { it.contacts.size }
}

class ContactsListStore(
    private val app: HauswartApp,
) : Store<ContactsListState>(ContactsListState()) {
    private var all: List<Contact> = emptyList()

    init {
        onChange(app, "contacts") { load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect { update { s -> s.copy(pending = pendingGroupOf(app, CONTACTS_NEW)) } }
        }
    }

    fun refresh() {
        load()
    }

    fun sendPending() {
        scope.launch { app.outbox.sendNow() }
    }

    fun retryPending(id: String) {
        launch({ e -> update { it.copy(actionError = e) } }) { app.retryPending(id) }
    }

    fun discardPending(id: String) {
        launch({ e -> update { it.copy(actionError = e) } }) { app.discardPending(id) }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    fun search(query: String) {
        update { it.copy(query = query) }
        show()
    }

    fun setEmergencyOnly(value: Boolean) {
        update { it.copy(emergencyOnly = value) }
        show()
    }

    private fun load() {
        update { it.copy(loading = all.isEmpty(), error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val reads = app.reads()
            all = reads.contacts(app)
            update { it.copy(offlineText = reads.hint()) }
            show()
            update { it.copy(loading = false) }
        }
    }

    private fun show() {
        val state = current
        val needle = state.query.trim().lowercase()
        val matching =
            all.filter { c ->
                (!state.emergencyOnly || c.emergency) &&
                    (needle.isEmpty() || listOfNotNull(c.name, c.company, c.notes).any { it.lowercase().contains(needle) })
            }
        val groups =
            CONTACT_KINDS.mapNotNull { kind ->
                val members = matching.filter { it.kind == kind }
                if (members.isEmpty()) null else ContactGroup(kind, tr("contact_group_$kind"), members)
            }
        update { it.copy(groups = groups, total = all.size) }
    }
}

data class ContactDetailState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val contact: ContactDetail? = null,
    val deleting: Boolean = false,
    /** A failed delete; the contact is still shown. */
    val actionError: UiError? = null,
    /** True once the contact is gone: the screen closes. */
    val deleted: Boolean = false,
    /** This device keeps the contact in the phone's address book (iOS; the choice is stored on the device only). */
    val onPhone: Boolean = false,
    /** False for a contact with neither phone number nor e-mail address: the switch is not offered. */
    val canBeOnPhone: Boolean = false,
    /** [onPhone] is set but the system blocks the address book: the person has to allow it in the system settings. */
    val phoneAccessBlocked: Boolean = false,
    /** "Offline. Stand: ..." while the contact is the copy on the device, else null; deleting needs the server then. */
    val offlineText: String? = null,
)

class ContactDetailStore(
    private val app: HauswartApp,
    private val id: String,
) : Store<ContactDetailState>(ContactDetailState()) {
    private val phonePrefs = PhoneContactPrefs(app.settings)
    private var phoneAccess = PHONE_ACCESS_UNKNOWN

    init {
        onChange(app, "contacts") { if (!current.deleted) load() }
        onChange(app, TOPIC_CONTACT_SYNC, reconnect = false) { showPhone() }
        load()
    }

    fun refresh() {
        load()
    }

    fun setOnPhone(value: Boolean) {
        phonePrefs.setChosen(id, value)
        app.changed(TOPIC_CONTACT_SYNC)
    }

    /** The app reports what the system allows: one of the `PHONE_ACCESS_` values. */
    fun setPhoneAccess(value: String) {
        phoneAccess = value
        showPhone()
    }

    private fun showPhone() {
        update {
            val possible = it.contact?.let { c -> canBeOnPhone(c.phone, c.email) } ?: false
            val onPhone = possible && id in phonePrefs.chosen()
            it.copy(onPhone = onPhone, canBeOnPhone = possible, phoneAccessBlocked = onPhone && phoneAccess == PHONE_ACCESS_DENIED)
        }
    }

    fun delete() {
        if (current.deleting) return
        update { it.copy(deleting = true, actionError = null) }
        launch({ e -> update { it.copy(deleting = false, actionError = e) } }) {
            app.api.contacts.contactsDelete(id)
            update { it.copy(deleting = false, deleted = true) }
            app.changedAt("contacts/$id", "contacts")
        }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    private fun load() {
        update { it.copy(loading = it.contact == null, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val reads = app.reads()
            val contact = reads.contactDetail(app, id)
            update { it.copy(loading = false, contact = contact, offlineText = reads.hint()) }
            showPhone()
        }
    }
}

/** What the form holds: every field as the person typed it. */
data class ContactForm(
    val kind: String = "other",
    val name: String = "",
    val company: String = "",
    val phone: String = "",
    val email: String = "",
    val url: String = "",
    val address: String = "",
    val notes: String = "",
    val emergency: Boolean = false,
    val guestVisible: Boolean = false,
) {
    /** How many of the fields in "Weitere Angaben" (Firma, Webseite, Adresse, Notizen, Notfallkontakt, Für Gäste sichtbar) hold something. */
    fun moreFilled(): Int =
        countFilled(company.isNotBlank(), url.isNotBlank(), address.isNotBlank(), notes.isNotBlank(), emergency, guestVisible)

    /** The line under "Weitere Angaben" when the contact is shown outside the household's pages: the emergency page, guest links. */
    fun moreSummary(): String =
        listOf(
            if (emergency) tr("contact_more_summary_emergency") else "",
            if (guestVisible) tr("contact_more_summary_guest") else "",
        ).filter { it.isNotEmpty() }.joinToString(" · ")
}

data class ContactEditState(
    val isNew: Boolean,
    /** Loading the contact to edit. The form is shown once [initial] is there. */
    val loading: Boolean,
    val loadError: UiError? = null,
    /** The values the form starts with; the screen keeps its own copy while the person types. */
    val initial: ContactForm? = null,
    val saving: Boolean = false,
    val error: UiError? = null,
    /** Messages per form field (`name`, `email`, `url`, ...), shown under the field. */
    val fieldErrors: Map<String, String> = emptyMap(),
    /** The id of the saved contact; the screen closes when it is set. */
    val savedId: String? = null,
    /** A new contact was kept on the device (no server): the screen says so and closes; the contact shows as waiting above the list. */
    val queued: Boolean = false,
) {
    /** A field in "Weitere Angaben" has an error, also one the server reported: the section has to be open. */
    val moreHasError: Boolean
        get() = anyErrorIn(fieldErrors, setOf("company", "url", "address", "notes", "emergency", "guestVisible"))
}

/** Creates a contact ([id] null) or edits one. */
class ContactEditStore(
    private val app: HauswartApp,
    private val id: String?,
) : Store<ContactEditState>(
        ContactEditState(isNew = id == null, loading = id != null, initial = if (id == null) ContactForm() else null),
    ) {
    init {
        if (id != null) load(id)
    }

    fun retry() {
        if (id != null) load(id)
    }

    fun save(form: ContactForm) {
        if (current.saving) return
        if (form.name.isBlank()) {
            update { it.copy(fieldErrors = mapOf("name" to tr("m_field_required")), error = null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        launch({ e -> update { it.copy(saving = false, error = if (e.fields.isEmpty()) e else null, fieldErrors = e.fields) } }) {
            val saved =
                if (id == null) {
                    val body =
                        ContactsCreateRequest(
                            kind = form.kind,
                            name = form.name.trim(),
                            company = form.company.trim().ifEmpty { null },
                            phone = form.phone.trim().ifEmpty { null },
                            email = form.email.trim().ifEmpty { null },
                            url = form.url.trim().ifEmpty { null },
                            address = form.address.trim().ifEmpty { null },
                            notes = form.notes.trim().ifEmpty { null },
                            emergency = form.emergency,
                            guestVisible = form.guestVisible,
                        )
                    when (val delivery = newContactDelivery(app, body)) {
                        is Delivery.Sent -> delivery.value
                        Delivery.Queued -> {
                            update { it.copy(saving = false, queued = true) }
                            return@launch
                        }
                    }
                } else {
                    app.api.contacts.contactsUpdate(
                        id,
                        ContactsUpdateRequest(
                            kind = form.kind,
                            name = form.name.trim(),
                            company = Patch.of(form.company.trim().ifEmpty { null }),
                            phone = Patch.of(form.phone.trim().ifEmpty { null }),
                            email = form.email.trim(),
                            url = form.url.trim(),
                            address = Patch.of(form.address.trim().ifEmpty { null }),
                            notes = Patch.of(form.notes.trim().ifEmpty { null }),
                            emergency = form.emergency,
                            guestVisible = form.guestVisible,
                        ),
                    )
                }
            if (id != null) app.changedAt("contacts/$id", "contacts")
            update { it.copy(saving = false, savedId = saved.id) }
        }
    }

    private fun load(contactId: String) {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val c = app.api.contacts.contactsGet(contactId)
            val form =
                ContactForm(
                    kind = c.kind,
                    name = c.name,
                    company = c.company ?: "",
                    phone = c.phone ?: "",
                    email = c.email ?: "",
                    url = c.url ?: "",
                    address = c.address ?: "",
                    notes = c.notes ?: "",
                    emergency = c.emergency,
                    guestVisible = c.guestVisible,
                )
            update { it.copy(loading = false, initial = form) }
        }
    }
}
