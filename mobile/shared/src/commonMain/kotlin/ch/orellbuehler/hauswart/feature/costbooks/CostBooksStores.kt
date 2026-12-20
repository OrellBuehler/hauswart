package ch.orellbuehler.hauswart.feature.costbooks

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostBooksCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostBooksParticipantsPutRequest
import ch.orellbuehler.hauswart.api.generated.CostBooksUpdateRequest
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.feature.costs.BOOK_MORE_FIELDS
import ch.orellbuehler.hauswart.feature.costs.CostKeys
import ch.orellbuehler.hauswart.feature.costs.CostOption
import ch.orellbuehler.hauswart.feature.costs.bookMoreFilled
import ch.orellbuehler.hauswart.feature.costs.bookMoreSummary
import ch.orellbuehler.hauswart.feature.costs.costSplitLabel
import ch.orellbuehler.hauswart.feature.costs.fetchAllBooks
import ch.orellbuehler.hauswart.feature.costs.isGroupBook
import ch.orellbuehler.hauswart.feature.costs.knowsBookPeople
import ch.orellbuehler.hauswart.feature.costs.rememberBook
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

const val COST_BOOK_NAME_MAX = 60

/** The icons a book can carry, keyed by the name stored on the book, with the key of the label. */
private val ICON_LABELS: List<Pair<String, String>> =
    listOf(
        "house" to "house",
        "shopping-basket" to "shopping",
        "car" to "car",
        "plane" to "travel",
        "tent" to "camping",
        "users" to "group",
        "utensils" to "food",
        "party-popper" to "party",
        "gift" to "gifts",
        "heart" to "heart",
        "baby" to "child",
        "paw-print" to "pet",
        "bike" to "bike",
        "graduation-cap" to "education",
        "briefcase" to "work",
        "hammer" to "renovation",
        "piggy-bank" to "savings",
        "wallet" to "wallet",
    )

/** The icon choices of the book form. */
fun bookIconOptions(): List<CostOption> = ICON_LABELS.map { (key, label) -> CostOption(key, tr("costbook_icon_$label")) }

/** The label of a stored icon name; null for none or one this build does not know. */
fun bookIconLabel(icon: String?): String? = ICON_LABELS.firstOrNull { it.first == icon }?.let { tr("costbook_icon_${it.second}") }

private val BOOK_SPLITS: List<String> = CostBooksCreateRequest.DEFAULT_SPLIT_MODE_VALUES

/** The default splits a book can have: a group book has no split by ownership (its people are not all members). */
fun bookSplitOptions(group: Boolean = false): List<CostOption> =
    BOOK_SPLITS.filter { !group || it != "ownership" }.map { CostOption(it, costSplitLabel(it)) }

fun bookSplitHint(mode: String): String = if (mode in BOOK_SPLITS) tr("costbook_split_${mode}_hint") else ""

/** One book of the list. */
data class BookRowView(
    val id: String,
    val name: String,
    val icon: String?,
    val isDefault: Boolean,
    val archived: Boolean,
    val taxRelevant: Boolean,
    /** A book with people of its own (some outside the household): its balances are separate. */
    val group: Boolean,
    /** The names of a group book's people ("Anna, Ben, Carla (extern)"); null for a book of the household. */
    val people: String?,
    /** "Nach Eigentumsanteilen · 12 Einträge · 2 Zahlungen". */
    val meta: String,
    val canMakeDefault: Boolean,
    val canMoveUp: Boolean,
    val canMoveDown: Boolean,
)

data class CostBooksState(
    /** "Offline. Stand: ..." while the screen comes from the copy on the device. */
    val offlineText: String? = null,
    val loading: Boolean = true,
    val error: UiError? = null,
    val open: List<BookRowView> = emptyList(),
    val archived: List<BookRowView> = emptyList(),
    val total: Int = 0,
    val busyId: String? = null,
    val actionError: UiError? = null,
    val notice: String? = null,
)

/** The reason a book could not be deleted or archived, in words; null for any other error. */
internal fun bookConflictMessage(
    e: UiError,
    name: String,
): String? {
    if (e.code != "conflict") return null
    val details = e.details as? JsonObject
    val entries = (details?.get("entryCount") as? JsonPrimitive)?.longOrNull
    val payments = (details?.get("settlementCount") as? JsonPrimitive)?.longOrNull
    return if (entries != null && payments != null) {
        tr(
            "costbook_error_in_use",
            "name" to name,
            "entries" to tr("costbook_entry_count", "count" to entries),
            "payments" to tr("costbook_payment_count", "count" to payments),
        )
    } else {
        tr("costbook_error_last")
    }
}

/** Why a book could not be made the default, in words; null for any other error. */
internal fun bookDefaultMessage(
    e: UiError,
    name: String,
): String? =
    when {
        e.code == "invalid_request" && "isDefault" in e.fields -> tr("costbook_error_default_archived", "name" to name)
        e.code == "conflict" -> tr("costbook_error_default_conflict")
        else -> null
    }

/** The cost books: the ones that take entries (in order), and the archived ones. */
class CostBooksStore(
    private val app: HauswartApp,
) : Store<CostBooksState>(CostBooksState()) {
    private var books: List<CostBook> = emptyList()

    init {
        onChange(app, "costs") { load() }
        load()
    }

    fun refresh() {
        load()
    }

    /** Makes the costs page show the book [id] the next time it opens (the book list opens a book's costs). */
    fun open(id: String) = app.rememberBook(id)

    fun archive(id: String) = setArchived(id, true)

    fun restore(id: String) = setArchived(id, false)

    private fun setArchived(
        id: String,
        archive: Boolean,
    ) {
        val book = books.firstOrNull { it.id == id } ?: return
        run(id, { e -> bookConflictMessage(e, book.name) }) {
            app.api.costs.costBooksUpdate(id, CostBooksUpdateRequest(archived = archive))
            tr(if (archive) "costbook_archived_toast" else "costbook_restored_toast", "name" to book.name)
        }
    }

    fun makeDefault(id: String) {
        val book = books.firstOrNull { it.id == id } ?: return
        run(id, { e -> bookDefaultMessage(e, book.name) }) {
            app.api.costs.costBooksUpdate(id, CostBooksUpdateRequest(isDefault = true))
            tr("costbook_default_toast", "name" to book.name)
        }
    }

    fun delete(id: String) {
        val book = books.firstOrNull { it.id == id } ?: return
        run(id, { e -> bookConflictMessage(e, book.name) }) {
            app.api.costs.costBooksDelete(id)
            tr("costbook_deleted_toast", "name" to book.name)
        }
    }

    fun deleteText(id: String): String = tr("costbook_delete_description", "name" to (books.firstOrNull { it.id == id }?.name ?: ""))

    /** Moves an open book one place up (-1) or down (1); the order is kept by every book's `sortOrder`. */
    fun move(
        id: String,
        delta: Int,
    ) {
        val open = books.filter { it.archivedAt == null }
        val from = open.indexOfFirst { it.id == id }
        val to = from + delta
        if (from < 0 || to !in open.indices || current.busyId != null) return
        val order = open.toMutableList().also { it.add(to, it.removeAt(from)) }
        update { it.copy(busyId = id, actionError = null) }
        launch({ e ->
            update { it.copy(busyId = null, actionError = e) }
            app.changedAt("costs/all", "costs")
        }) {
            order.forEachIndexed { position, book ->
                if (book.sortOrder != position.toLong()) {
                    app.api.costs.costBooksUpdate(book.id, CostBooksUpdateRequest(sortOrder = position.toLong()))
                }
            }
            update { it.copy(busyId = null) }
            app.changedAt("costs/all", "costs")
        }
    }

    private fun run(
        id: String,
        explain: (UiError) -> String?,
        block: suspend () -> String,
    ) {
        if (current.busyId != null) return
        update { it.copy(busyId = id, actionError = null) }
        launch({ e ->
            update { it.copy(busyId = null, actionError = explain(e)?.let { text -> UiError(text, e.code) } ?: e) }
            app.changedAt("costs/all", "costs")
        }) {
            val message = block()
            update { it.copy(busyId = null, notice = message) }
            app.changedAt("costs/all", "costs")
        }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    fun dismissNotice() {
        update { it.copy(notice = null) }
    }

    private fun load() {
        update { it.copy(loading = books.isEmpty(), error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val reads = app.reads()
            books = reads.read(CostKeys.BOOKS) { fetchAllBooks(app) }
            val open = books.filter { it.archivedAt == null }
            update {
                it.copy(
                    loading = false,
                    offlineText = reads.hint(),
                    open = open.mapIndexed { i, b -> row(b, i > 0, i < open.size - 1) },
                    archived = books.filter { b -> b.archivedAt != null }.map { b -> row(b, false, false) },
                    total = books.size,
                )
            }
        }
    }

    private fun row(
        b: CostBook,
        up: Boolean,
        down: Boolean,
    ) = BookRowView(
        id = b.id,
        name = b.name,
        icon = b.icon,
        isDefault = b.isDefault,
        archived = b.archivedAt != null,
        taxRelevant = b.taxRelevant,
        group = isGroupBook(b),
        people = if (isGroupBook(b)) peopleLine(b) else null,
        meta =
            listOf(
                costSplitLabel(b.defaultSplitMode),
                tr("costbook_entry_count", "count" to b.entryCount),
                tr("costbook_payment_count", "count" to b.settlementCount),
            ).joinToString(" · "),
        canMakeDefault = b.archivedAt == null && !b.isDefault,
        canMoveUp = up,
        canMoveDown = down,
    )
}

/** The people of a group book in a line, outside people marked. */
internal fun peopleLine(book: CostBook): String =
    book.participants.orEmpty().joinToString(", ") { p ->
        val name = p.name ?: tr("cost_person_unknown")
        when {
            p.outside && p.archived -> tr("m_person_outside_archived", "name" to name)
            p.outside -> tr("m_person_outside", "name" to name)
            p.archived -> tr("cost_book_archived_option", "name" to name)
            else -> name
        }
    }

/**
 * What the book form holds. [icon] is empty for none. [ownPeople] makes it a group book with the [people] listed (members
 * by `userId`, people outside the household by name or, once saved, `participantId`); otherwise the book is for the whole
 * household and [people] is not sent.
 */
data class BookForm(
    val name: String = "",
    val icon: String = "",
    val defaultSplitMode: String = "ownership",
    val taxRelevant: Boolean = false,
    val ownPeople: Boolean = false,
    val people: List<BookPersonForm> = emptyList(),
)

/** What a screen draws of the form: the split choices of the people chosen, and the people section (null when the server knows no group books). */
data class BookFormView(
    val splits: List<CostOption>,
    val splitHint: String,
    val people: BookPeopleView?,
    /** How many fields of the section "Weitere Angaben" hold something other than their default. */
    val moreFilled: Int = 0,
    /** How new entries in the book start: "Nach Eigentum geteilt, steuerrelevant". */
    val moreSummary: String = "",
    /** A field of the section has an error: it opens. */
    val moreInvalid: Boolean = false,
)

data class BookEditState(
    val isNew: Boolean,
    val loading: Boolean,
    val loadError: UiError? = null,
    val initial: BookForm? = null,
    val icons: List<CostOption> = emptyList(),
    val saving: Boolean = false,
    val error: UiError? = null,
    val fieldErrors: Map<String, String> = emptyMap(),
    val savedId: String? = null,
    /** The server knows group books (it lists the people of its books), so the people section is offered. */
    val peopleSupported: Boolean = false,
    /** The household's members, to tick for a group book. */
    val members: List<CostOption> = emptyList(),
    /** The people the server refused to leave out, "Carla (3 Einträge, 1 Zahlung)"; the form offers to archive them instead. */
    val conflicts: List<String> = emptyList(),
)

/** Makes a book ([id] null) or changes one. */
class BookEditStore(
    private val app: HauswartApp,
    private val id: String?,
) : Store<BookEditState>(
        BookEditState(
            isNew = id == null,
            loading = id != null,
            initial = if (id == null) BookForm() else null,
            icons = bookIconOptions(),
        ),
    ) {
    private var book: CostBook? = null
    private var conflicting: List<PeopleConflict> = emptyList()

    init {
        if (id != null) load(id) else probePeople()
    }

    fun retry() {
        if (id != null) load(id) else probePeople()
    }

    fun splitHint(mode: String): String = bookSplitHint(mode)

    /** What the screen draws of [form]: the splits that fit its people and the people section. */
    fun view(form: BookForm): BookFormView {
        val state = current
        val people =
            if (!state.peopleSupported) {
                null
            } else {
                bookPeopleView(
                    form = form,
                    members = state.members,
                    serverError = state.fieldErrors["participants"],
                    hasEntries = (book?.entryCount ?: 0L) > 0,
                    wasGroup = isGroupBook(book),
                    conflicts = state.conflicts,
                )
            }
        return BookFormView(
            bookSplitOptions(group = form.ownPeople),
            splitHint(form.defaultSplitMode),
            people,
            bookMoreFilled(form),
            bookMoreSummary(form),
            anyErrorIn(state.fieldErrors, BOOK_MORE_FIELDS),
        )
    }

    /** Switches between the whole household and people of the book's own; a group book never splits by ownership. */
    fun setOwnPeople(
        form: BookForm,
        own: Boolean,
    ): BookForm = if (own) ownPeopleOf(form, current.members) else form.copy(ownPeople = false)

    fun toggleMember(
        form: BookForm,
        userId: String,
    ): BookForm = toggleMemberIn(form, userId)

    /** Why [name] cannot be added as a person outside the household, null when it can. */
    fun nameProblem(
        form: BookForm,
        name: String,
    ): String? = nameProblemOf(form, name)

    fun addOutside(
        form: BookForm,
        name: String,
    ): BookForm = addOutsideTo(form, name)

    fun renameOutside(
        form: BookForm,
        key: String,
        name: String,
    ): BookForm = renameOutsideIn(form, key, name)

    fun setPersonArchived(
        form: BookForm,
        key: String,
        archived: Boolean,
    ): BookForm = archivePersonIn(form, key, archived)

    fun removePerson(
        form: BookForm,
        key: String,
    ): BookForm = removePersonFrom(form, key)

    /** Keeps the people a refused save could not leave out, closed to new entries instead. */
    fun archiveConflicting(form: BookForm): BookForm {
        val next = archiveConflicting(form, conflicting, current.members)
        conflicting = emptyList()
        update { it.copy(conflicts = emptyList(), fieldErrors = emptyMap()) }
        return next
    }

    fun save(form: BookForm) {
        if (current.saving) return
        val name = form.name.trim()
        if (name.isEmpty()) {
            update { it.copy(fieldErrors = mapOf("name" to tr("m_field_required")), error = null) }
            return
        }
        if (name.length > COST_BOOK_NAME_MAX) {
            update { it.copy(fieldErrors = mapOf("name" to tr("field_too_long", "max" to COST_BOOK_NAME_MAX)), error = null) }
            return
        }
        val withPeople = current.peopleSupported && form.ownPeople
        val check = checkBookPeople(form.copy(ownPeople = withPeople))
        if (!check.ok) {
            update { it.copy(fieldErrors = mapOf("participants" to (check.first ?: "")), error = null, conflicts = emptyList()) }
            return
        }
        val request =
            form.copy(
                ownPeople = withPeople,
                defaultSplitMode =
                    if (withPeople &&
                        form.defaultSplitMode == "ownership"
                    ) {
                        "equal"
                    } else {
                        form.defaultSplitMode
                    },
            )
        conflicting = emptyList()
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap(), conflicts = emptyList()) }
        launch({ e -> failed(e) }) {
            val saved = book?.let { change(it, name, request) } ?: create(name, request)
            app.changedAt("costs/all", "costs")
            update { it.copy(saving = false, savedId = saved.id) }
        }
    }

    private suspend fun create(
        name: String,
        form: BookForm,
    ): CostBook =
        app.api.costs.costBooksCreate(
            CostBooksCreateRequest(
                name = name,
                icon = form.icon.ifEmpty { null },
                defaultSplitMode = form.defaultSplitMode,
                taxRelevant = form.taxRelevant,
                participants = createParticipants(form),
            ),
        )

    /**
     * The people first (a 409 there leaves everything as it was), then the rest against the book the people answered with, so a
     * save that is tried again after a failure sends only what is still different.
     */
    private suspend fun change(
        before: CostBook,
        name: String,
        form: BookForm,
    ): CostBook {
        var now = before
        if (current.peopleSupported) {
            participantsChange(form, before)?.let { list ->
                now = app.api.costs.costBooksParticipantsPut(before.id, CostBooksParticipantsPutRequest(putParticipants(list)))
                book = now
            }
        }
        val icon = form.icon.ifEmpty { null }
        val request =
            CostBooksUpdateRequest(
                name = name.takeIf { it != now.name },
                icon = if (icon != now.icon) Patch.of(icon) else Patch.Keep,
                defaultSplitMode = form.defaultSplitMode.takeIf { it != now.defaultSplitMode },
                taxRelevant = form.taxRelevant.takeIf { it != now.taxRelevant },
            )
        if (request == CostBooksUpdateRequest()) return now
        return app.api.costs
            .costBooksUpdate(before.id, request)
            .also { book = it }
    }

    private fun failed(e: UiError) {
        val people = peopleConflictsOf(e)
        if (people.isNotEmpty()) {
            conflicting = people
            val lines = people.map { conflictLine(it, current.members) }
            update { it.copy(saving = false, error = null, fieldErrors = emptyMap(), conflicts = lines) }
            return
        }
        val fields = if (e.code == "conflict") mapOf("name" to tr("costbook_error_name_taken")) else e.fields
        update { it.copy(saving = false, error = if (fields.isEmpty()) e else null, fieldErrors = fields) }
    }

    /** A new book has no `participants` to tell whether the server knows group books: ask for the first book of the list. */
    private fun probePeople() {
        launch({ e -> update { it.copy(error = e) } }) {
            val page = app.api.costs.costBooksList(limit = 1)
            val members = app.household.get().members
            update { it.copy(peopleSupported = knowsBookPeople(page.items), members = members.map { m -> CostOption(m.id, m.name) }) }
        }
    }

    private fun load(bookId: String) {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val b = app.api.costs.costBooksGet(bookId)
            val members = if (b.participants != null) app.household.get().members else emptyList()
            book = b
            update {
                it.copy(
                    loading = false,
                    initial = bookFormOf(b),
                    peopleSupported = b.participants != null,
                    members = members.map { m -> CostOption(m.id, m.name) },
                )
            }
        }
    }
}

/** The form of a book as it is now. */
internal fun bookFormOf(b: CostBook): BookForm =
    BookForm(
        name = b.name,
        icon = b.icon ?: "",
        defaultSplitMode = b.defaultSplitMode,
        taxRelevant = b.taxRelevant,
        ownPeople = isGroupBook(b),
        people = peopleFormOf(b),
    )
