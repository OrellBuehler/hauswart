package ch.orellbuehler.hauswart.feature.costbooks

import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostBooksCreateRequestParticipantsItem
import ch.orellbuehler.hauswart.api.generated.CostBooksParticipantsPutRequestParticipantsItem
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.CostOption
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

/*
 * The people section of the book form. A book is for everybody in the household (the default) or a group book with people
 * of its own: some of the household's members and people outside it. What the person edits becomes the `participants` of
 * `POST /cost-books` or `PUT /cost-books/{id}/participants`.
 */

const val COST_BOOK_PARTICIPANTS_MAX = 20
const val COST_BOOK_PARTICIPANT_NAME_MAX = 60

/** One person of the book form. [key] keys the row in the list and is never sent. */
data class BookPersonForm(
    val key: String,
    /** The member's user id; empty for a person outside the household. */
    val userId: String,
    /** The id of an outside person who is in the book already; empty for a new one and for a member. */
    val participantId: String,
    /** The name of an outside person as typed; members have the name of the household. */
    val name: String,
    val archived: Boolean,
)

internal fun memberPerson(
    userId: String,
    archived: Boolean = false,
): BookPersonForm = BookPersonForm("m:$userId", userId, "", "", archived)

/** The people of a book as the form shows them: its own people for a group book, none for an ordinary one. */
internal fun peopleFormOf(book: CostBook): List<BookPersonForm> =
    if (book.group != true) {
        emptyList()
    } else {
        book.participants.orEmpty().map { p ->
            if (p.outside) {
                val id = p.participantId ?: p.id
                BookPersonForm("o:$id", "", id, p.name ?: "", p.archived)
            } else {
                memberPerson(p.userId ?: p.id, p.archived)
            }
        }
    }

/** "Own people" for the first time: every member of the household is part of it until the person unticks them. */
internal fun ownPeopleOf(
    form: BookForm,
    members: List<CostOption>,
): BookForm {
    val people = form.people.ifEmpty { members.map { memberPerson(it.value) } }
    val split = if (form.defaultSplitMode == "ownership") "equal" else form.defaultSplitMode
    return form.copy(ownPeople = true, people = people, defaultSplitMode = split)
}

internal fun toggleMemberIn(
    form: BookForm,
    userId: String,
): BookForm =
    if (form.people.any { it.userId == userId }) {
        form.copy(people = form.people.filter { it.userId != userId })
    } else {
        form.copy(people = form.people + memberPerson(userId))
    }

private fun nameKey(name: String): String = name.trim().lowercase()

private fun outsideOf(form: BookForm): List<BookPersonForm> = form.people.filter { it.userId.isEmpty() }

/** What is wrong with a name for a person outside the household; [except] is the row being renamed. */
internal fun nameProblemOf(
    form: BookForm,
    name: String,
    except: String? = null,
): String? {
    val trimmed = name.trim()
    return when {
        trimmed.isEmpty() -> tr("m_field_required")
        trimmed.length > COST_BOOK_PARTICIPANT_NAME_MAX -> tr("costbook_people_name_too_long", "max" to COST_BOOK_PARTICIPANT_NAME_MAX)
        outsideOf(form).any { it.key != except && nameKey(it.name) == nameKey(trimmed) } -> tr("costbook_people_name_duplicate")
        else -> null
    }
}

/** The key a new person gets: not one a row of the form has. */
private fun nextKey(form: BookForm): String {
    val used = form.people.filter { it.key.startsWith("n") }.mapNotNull { it.key.drop(1).toIntOrNull() }
    return "n${(used.maxOrNull() ?: 0) + 1}"
}

/** Adds a person outside the household; the form is returned as it was when the name does not do ([nameProblemOf] says why). */
internal fun addOutsideTo(
    form: BookForm,
    name: String,
): BookForm =
    if (nameProblemOf(form, name) != null) {
        form
    } else {
        form.copy(people = form.people + BookPersonForm(nextKey(form), "", "", name.trim(), false))
    }

internal fun renameOutsideIn(
    form: BookForm,
    key: String,
    name: String,
): BookForm = form.copy(people = form.people.map { if (it.key == key && it.userId.isEmpty()) it.copy(name = name) else it })

internal fun archivePersonIn(
    form: BookForm,
    key: String,
    archived: Boolean,
): BookForm = form.copy(people = form.people.map { if (it.key == key) it.copy(archived = archived) else it })

internal fun removePersonFrom(
    form: BookForm,
    key: String,
): BookForm = form.copy(people = form.people.filter { it.key != key })

/** What stops the people from being saved: the count (at least two, at most twenty) and a name per row; empty for an ordinary book. */
internal class BookPeopleCheck(
    val people: String?,
    val names: Map<String, String>,
) {
    val ok: Boolean get() = people == null && names.isEmpty()

    /** The one message that says why a save did not go out. */
    val first: String? get() = people ?: names.values.firstOrNull()
}

internal fun checkBookPeople(form: BookForm): BookPeopleCheck {
    if (!form.ownPeople) return BookPeopleCheck(null, emptyMap())
    val count =
        when {
            form.people.size < 2 -> tr("costbook_people_min")
            form.people.size > COST_BOOK_PARTICIPANTS_MAX -> tr("costbook_people_max", "max" to COST_BOOK_PARTICIPANTS_MAX)
            else -> null
        }
    val names = outsideOf(form).mapNotNull { row -> nameProblemOf(form, row.name, row.key)?.let { row.key to it } }.toMap()
    return BookPeopleCheck(count, names)
}

/** One person of a `participants` list, before it becomes the generated type of the request. */
internal data class PersonRequest(
    val userId: String? = null,
    val participantId: String? = null,
    val name: String? = null,
    val archived: Boolean? = null,
)

/** A member by `userId`, an outside person who is in the book by `participantId`, a new one by `name`; `archived` only when it is. */
internal fun participantsRequest(form: BookForm): List<PersonRequest> =
    form.people.map { p ->
        val archived = if (p.archived) true else null
        when {
            p.userId.isNotEmpty() -> PersonRequest(userId = p.userId, archived = archived)
            p.participantId.isNotEmpty() -> PersonRequest(participantId = p.participantId, name = p.name.trim(), archived = archived)
            else -> PersonRequest(name = p.name.trim())
        }
    }

/** The `participants` of `POST /cost-books`: only for a group book, and a new person cannot start archived. */
internal fun createParticipants(form: BookForm): List<CostBooksCreateRequestParticipantsItem>? =
    if (!form.ownPeople) {
        null
    } else {
        participantsRequest(form).map {
            CostBooksCreateRequestParticipantsItem(userId = it.userId, participantId = it.participantId, name = it.name)
        }
    }

/**
 * The `participants` of `PUT /cost-books/{id}/participants` when the people differ from the book's: the list for a group
 * book, an empty one to make a group book an ordinary one again; null when nothing changed.
 */
internal fun participantsChange(
    form: BookForm,
    book: CostBook,
): List<PersonRequest>? {
    val wasGroup = book.group == true
    if (!form.ownPeople) return if (wasGroup) emptyList() else null
    val next = participantsRequest(form)
    if (!wasGroup) return next
    val before = participantsRequest(BookForm(ownPeople = true, people = peopleFormOf(book)))
    return next.takeIf { it != before }
}

internal fun putParticipants(list: List<PersonRequest>): List<CostBooksParticipantsPutRequestParticipantsItem> =
    list.map { CostBooksParticipantsPutRequestParticipantsItem(it.userId, it.participantId, it.name, it.archived) }

/** A person a 409 on the participants says cannot be left out: they are part of entries or payments. */
internal data class PeopleConflict(
    val userId: String,
    val participantId: String,
    val name: String,
    val entryCount: Long,
    val settlementCount: Long,
)

private fun conflictOf(value: JsonElement): PeopleConflict? {
    val row = value as? JsonObject ?: return null
    val userId = (row["userId"] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
    val participantId = (row["participantId"] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
    if (userId.isEmpty() && participantId.isEmpty()) return null
    return PeopleConflict(
        userId = userId,
        participantId = participantId,
        name = (row["name"] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty(),
        entryCount = (row["entryCount"] as? JsonPrimitive)?.longOrNull ?: 0,
        settlementCount = (row["settlementCount"] as? JsonPrimitive)?.longOrNull ?: 0,
    )
}

/** The people a 409 says cannot be left out; empty for any other error. */
internal fun peopleConflictsOf(e: UiError): List<PeopleConflict> {
    if (e.code != "conflict") return emptyList()
    val people = (e.details as? JsonObject)?.get("people") as? JsonArray ?: return emptyList()
    return people.mapNotNull { conflictOf(it) }
}

/** "Carla (3 Einträge, 1 Zahlung)". */
internal fun conflictLine(
    person: PeopleConflict,
    members: List<CostOption>,
): String {
    val name = if (person.userId.isNotEmpty()) members.firstOrNull { it.value == person.userId }?.label ?: person.name else person.name
    return tr(
        "costbook_people_conflict_person",
        "name" to name.ifEmpty { tr("cost_person_unknown") },
        "entries" to tr("costbook_entry_count", "count" to person.entryCount),
        "payments" to tr("costbook_payment_count", "count" to person.settlementCount),
    )
}

/**
 * The form with the people of a 409 kept, closed to new entries: left out they would have to be removed, which entries and
 * payments forbid. Somebody the form still has is archived in place; somebody it dropped comes back archived. A book for the
 * household cannot hold them, so the form turns into a group book.
 */
internal fun archiveConflicting(
    form: BookForm,
    conflicts: List<PeopleConflict>,
    members: List<CostOption>,
): BookForm {
    var next = if (form.ownPeople) form else ownPeopleOf(form, members)
    for (person in conflicts) {
        val row =
            next.people.firstOrNull {
                if (person.userId.isNotEmpty()) it.userId == person.userId else it.participantId == person.participantId
            }
        next =
            when {
                row != null -> archivePersonIn(next, row.key, true)
                person.userId.isNotEmpty() -> next.copy(people = next.people + memberPerson(person.userId, archived = true))
                else ->
                    next.copy(
                        people =
                            next.people + BookPersonForm("o:${person.participantId}", "", person.participantId, person.name, true),
                    )
            }
    }
    return next
}

/** A member of the household in the people section. */
data class BookMemberChoice(
    /** The key of the member's row in the form, for [BookEditStore.setPersonArchived]. */
    val key: String,
    val userId: String,
    val name: String,
    val ticked: Boolean,
    /** Closed to new entries (only a ticked member can be). */
    val archived: Boolean,
    /** "Anna archivieren" or "Anna wiederherstellen", for the button of a ticked member; empty when the member is not in the book. */
    val archiveLabel: String,
)

/** A person outside the household in the people section. */
data class BookOutsideRow(
    val key: String,
    val name: String,
    val archived: Boolean,
    val nameError: String?,
    val archiveLabel: String,
    val removeLabel: String,
)

/** The people section of the book form as a screen draws it. */
data class BookPeopleView(
    /** Wer ist dabei: the book's own people (a group book) instead of the whole household. */
    val own: Boolean,
    val modeHint: String,
    val members: List<BookMemberChoice>,
    val outside: List<BookOutsideRow>,
    /** At least two, at most twenty, or what the server said about the list. */
    val error: String?,
    /** "3 Personen". */
    val count: String,
    /** Says what archived people are, while there are any. */
    val archivedHint: String?,
    /** An ordinary book that has entries: who is in them must be in the group. */
    val entriesHint: String?,
    /** Why people could not be left out, per person (a 409), with the offer to archive them instead. */
    val conflicts: List<String>,
)

internal fun bookPeopleView(
    form: BookForm,
    members: List<CostOption>,
    serverError: String?,
    hasEntries: Boolean,
    wasGroup: Boolean,
    conflicts: List<String>,
): BookPeopleView {
    val check = checkBookPeople(form)
    val own = form.ownPeople
    return BookPeopleView(
        own = own,
        modeHint = tr(if (own) "costbook_people_own_hint" else "costbook_people_household_hint"),
        members =
            members.map { member ->
                val row = form.people.firstOrNull { it.userId == member.value }
                BookMemberChoice(
                    key = memberPerson(member.value).key,
                    userId = member.value,
                    name = member.label,
                    ticked = row != null,
                    archived = row?.archived == true,
                    archiveLabel =
                        when {
                            row == null -> ""
                            row.archived -> tr("costbook_people_restore_person", "name" to member.label)
                            else -> tr("costbook_people_archive_person", "name" to member.label)
                        },
                )
            },
        outside =
            outsideOf(form).map { row ->
                val shown = row.name.ifBlank { tr("cost_person_unknown") }
                BookOutsideRow(
                    key = row.key,
                    name = row.name,
                    archived = row.archived,
                    nameError = check.names[row.key],
                    archiveLabel =
                        tr(if (row.archived) "costbook_people_restore_person" else "costbook_people_archive_person", "name" to shown),
                    removeLabel = tr("costbook_people_remove_person", "name" to shown),
                )
            },
        error = serverError ?: check.people,
        count = tr("costbook_people_count", "count" to form.people.size),
        archivedHint = if (form.people.any { it.archived }) tr("costbook_people_archived_hint") else null,
        entriesHint = if (own && !wasGroup && hasEntries) tr("costbook_people_has_entries") else null,
        conflicts = conflicts,
    )
}
