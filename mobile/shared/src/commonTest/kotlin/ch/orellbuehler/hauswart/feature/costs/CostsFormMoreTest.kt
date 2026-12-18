package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.feature.costbooks.BookForm
import ch.orellbuehler.hauswart.feature.inbox.AcceptForm
import ch.orellbuehler.hauswart.feature.recurring.RecurringForm
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The same cases as `src/lib/costs/more.test.ts`: the web and the apps say the same about every form. */
class CostsFormMoreTest {
    private val anna = PersonOption("u1", "Anna", 5000)
    private val ben = PersonOption("u2", "Ben", 5000)
    private val people = listOf(anna, ben)
    private val ctx = PaymentMore(household = "CHF", defaultPayer = "u1", people = people, bookMode = "ownership", taxApplies = false)

    private fun book(
        id: String = "b1",
        name: String = "Haushalt",
        split: String = "ownership",
    ) = CostBook(
        id = id,
        name = name,
        slug = name.lowercase(),
        icon = null,
        defaultSplitMode = split,
        taxRelevant = false,
        archivedAt = null,
        sortOrder = 0,
        isDefault = true,
        entryCount = 0,
        settlementCount = 0,
        createdAt = "2026-01-01T00:00:00.000Z",
        updatedAt = "2026-01-01T00:00:00.000Z",
    )

    private fun fresh() =
        CostForm(
            bookId = "b1",
            currency = "CHF",
            date = "2026-12-17",
            paidByUserId = "u1",
            participants = listOf("u1", "u2"),
            countsAsExpense = true,
        )

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun theLineJoinsThePhrasesAndCapitalisesTheFirst() {
        assertEquals("Bezahlt von dir, nach Eigentum geteilt", moreLine(listOf("bezahlt von dir", "nach Eigentum geteilt")))
        assertEquals("Bezahlt von dir", moreLine(listOf(null, "bezahlt von dir", "")))
        assertEquals("", moreLine(listOf(null)))
    }

    @Test
    fun anErrorOnAFieldInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("payee" to "zu lang"), COST_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("shareAmounts" to "x"), COST_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("title" to "Pflicht", "amountMinor" to "x", "date" to "x", "category" to "x"), COST_MORE_FIELDS))
        assertFalse(anyErrorIn(emptyMap(), COST_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("shares" to "x"), RECURRING_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("dayOfMonth" to "x"), RECURRING_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("startDate" to "x", "frequency" to "x"), RECURRING_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("participants" to "x"), QUICK_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("shareAmounts" to "x"), QUICK_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("amountMinor" to "x", "category" to "x"), QUICK_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("note" to "x"), SETTLEMENT_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("amountMinor" to "x"), SETTLEMENT_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("tagIds" to "x"), ACCEPT_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("taxRelevant" to "x"), BOOK_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("name" to "x"), BOOK_MORE_FIELDS))
    }

    @Test
    fun aNewCostEntryStartsWithNothingInTheSection() {
        assertEquals(0, costMoreFilled(fresh(), ctx))
        assertEquals("Bezahlt von dir, nach Eigentum geteilt", costMoreSummary(fresh(), ctx))
    }

    @Test
    fun theCostFormCountsWhatIsNotTheStartAndSaysWhatChangesTheMeaning() {
        data class Case(
            val form: CostForm,
            val filled: Int,
            val summary: String,
        )
        val cases =
            listOf(
                Case(fresh().copy(refund = true), 1, "Rückerstattung, bezahlt von dir, nach Eigentum geteilt"),
                Case(fresh().copy(currency = "EUR"), 1, "Bezahlt von dir, nach Eigentum geteilt, in EUR"),
                Case(fresh().copy(paidByUserId = "u2"), 1, "Bezahlt von Ben, nach Eigentum geteilt"),
                Case(fresh().copy(paidByUserId = ""), 1, "Noch nicht bezahlt, nach Eigentum geteilt"),
                Case(fresh().copy(severalPayers = true), 1, "Mehrere Zahler, nach Eigentum geteilt"),
                Case(fresh().copy(splitMode = "equal"), 1, "Bezahlt von dir, gleich unter allen geteilt"),
                Case(fresh().copy(splitMode = "equal", participants = listOf("u2")), 1, "Bezahlt von dir, gleich unter Ben geteilt"),
                Case(fresh().copy(splitMode = "none"), 1, "Bezahlt von dir, nicht geteilt"),
                Case(fresh().copy(splitMode = "custom"), 1, "Bezahlt von dir, individuell geteilt"),
                Case(fresh().copy(payee = "  "), 0, "Bezahlt von dir, nach Eigentum geteilt"),
                Case(fresh().copy(payee = "Muster AG"), 1, "Bezahlt von dir, nach Eigentum geteilt"),
                Case(fresh().copy(countsAsExpense = false), 1, "Bezahlt von dir, nach Eigentum geteilt"),
                Case(
                    fresh().copy(assetId = "a1", tagIds = listOf("t1"), notes = "Nachbestellen"),
                    3,
                    "Bezahlt von dir, nach Eigentum geteilt",
                ),
            )
        for (case in cases) {
            assertEquals(case.filled, costMoreFilled(case.form, ctx), case.summary)
            assertEquals(case.summary, costMoreSummary(case.form, ctx))
        }
    }

    @Test
    fun theCostFormCountsTheTaxClassOnlyWhereItMeansSomething() {
        val form = fresh().copy(deductible = "maintenance")
        assertEquals(0, costMoreFilled(form, ctx))
        assertEquals(1, costMoreFilled(form, ctx.copy(taxApplies = true)))
    }

    @Test
    fun theSplitIsMeasuredAgainstTheBookTheEntryIsIn() {
        val form = fresh().copy(splitMode = "equal")
        assertEquals(0, costMoreFilled(form, ctx.copy(bookMode = "equal")))
        assertEquals(1, costMoreFilled(form.copy(splitMode = "ownership"), ctx.copy(bookMode = "equal")))
    }

    @Test
    fun aPersonWhoIsGoneIsNamedAsUnknown() {
        assertEquals("Bezahlt von Unbekannt, nach Eigentum geteilt", costMoreSummary(fresh().copy(paidByUserId = "u9"), ctx))
    }

    @Test
    fun anArchivedPersonWhoIsNotTickedDoesNotMakeTheSplitDiffer() {
        val old = PersonOption("u3", "Carla", 0, archived = true)
        val withOld = ctx.copy(people = people + old)
        assertEquals(0, costMoreFilled(fresh().copy(splitMode = "equal"), withOld.copy(bookMode = "equal")))
    }

    @Test
    fun aNameListReadsLikeTheWebs() {
        assertEquals("Anna", nameList(listOf("Anna")))
        assertEquals("Anna und Ben", nameList(listOf("Anna", "Ben")))
        assertEquals("Anna, Ben und Carl", nameList(listOf("Anna", "Ben", "Carl")))
    }

    private val recurring =
        RecurringForm(
            bookId = "b1",
            currency = "CHF",
            paidByUserId = "u1",
            splitMode = "ownership",
            participants = listOf("u1", "u2"),
            interval = "1",
            dayOfMonth = "17",
            startDate = "2026-12-17",
        )

    @Test
    fun aNewRecurringCostStartsWithNothingInTheSection() {
        assertEquals(0, recurringMoreFilled(recurring, ctx))
        assertEquals("Bezahlt von dir, nach Eigentum geteilt", recurringMoreSummary(recurring, ctx))
    }

    @Test
    fun theRecurringFormCountsTheRhythmFieldsThatAreNotTheStart() {
        assertEquals(1, recurringMoreFilled(recurring.copy(interval = "3"), ctx))
        assertEquals(1, recurringMoreFilled(recurring.copy(endDate = "2027-12-17"), ctx))
        assertEquals(2, recurringMoreFilled(recurring.copy(interval = "2", endDate = "2027-12-17"), ctx))
    }

    @Test
    fun aDayCountsOnlyWhenItDiffersFromTheStartDatesDay() {
        assertEquals(0, recurringMoreFilled(recurring.copy(dayOfMonth = "17", dayTouched = true), ctx))
        assertEquals(1, recurringMoreFilled(recurring.copy(dayOfMonth = "31", dayTouched = true), ctx))
        assertEquals(0, recurringMoreFilled(recurring.copy(dayOfMonth = "31", dayTouched = false), ctx))
    }

    @Test
    fun aRecurringRefundInAnotherCurrencyIsNamed() {
        assertEquals(
            "Rückerstattung, bezahlt von dir, nach Eigentum geteilt, in EUR",
            recurringMoreSummary(recurring.copy(refund = true, currency = "EUR"), ctx),
        )
        assertEquals(2, recurringMoreFilled(recurring.copy(refund = true, currency = "EUR"), ctx))
    }

    private val accept =
        AcceptForm(
            bookId = "b1",
            category = "other",
            paidByUserId = "u1",
            participants = listOf("u1", "u2"),
            countsAsExpense = true,
        )

    @Test
    fun theDialogThatBooksASuggestionStartsWithNothingInTheSection() {
        assertEquals(0, acceptMoreFilled(accept, ctx, ""))
        assertEquals("Bezahlt von dir, nach Eigentum geteilt", acceptMoreSummary(accept, ctx))
    }

    @Test
    fun theDeviceTheBankOfferedIsNoChange() {
        assertEquals(0, acceptMoreFilled(accept.copy(assetId = "a1"), ctx, "a1"))
        assertEquals(1, acceptMoreFilled(accept.copy(assetId = "a2"), ctx, "a1"))
        assertEquals(0, acceptMoreFilled(accept.copy(assetId = ""), ctx, "a1"))
    }

    @Test
    fun theDialogCountsWhatThePersonChanged() {
        val form = accept.copy(paidByUserId = "u2", roomId = "r1", tagIds = listOf("t1"), notes = "x")
        assertEquals(4, acceptMoreFilled(form, ctx, ""))
        assertEquals("Bezahlt von Ben, nach Eigentum geteilt", acceptMoreSummary(form, ctx))
    }

    private fun quick(
        kind: String,
        ids: List<String>? = null,
    ) = QuickMore(defaultPayer = "u1", people = people, bookMode = "ownership", split = QuickSplit(kind, ids), today = "2026-12-17")

    private val quickForm = QuickForm(date = "2026-12-17", bookId = "b1", paidByUserId = "u1", participants = listOf("u1", "u2"))

    @Test
    fun aNewQuickEntryStartsWithNothingInTheSection() {
        assertEquals(0, quickMoreFilled(quickForm, quick("book_default")))
        assertEquals("Bezahlt von dir, nach Eigentum geteilt", quickMoreSummary(quickForm, quick("book_default")))
    }

    @Test
    fun theQuickEntrySaysEqualForABookThatSplitsEqually() {
        val equal = quick("book_default").let { QuickMore(it.defaultPayer, it.people, "equal", it.split, it.today) }
        assertEquals("Bezahlt von dir, gleich unter allen geteilt", quickMoreSummary(quickForm, equal))
    }

    @Test
    fun theQuickEntryNamesWhoPaidAndWhoItIsFor() {
        val form = quickForm.copy(paidByUserId = "u2", participants = listOf("u2"))
        assertEquals("Bezahlt von Ben, gleich unter Ben geteilt", quickMoreSummary(form, quick("equal", listOf("u2"))))
        assertEquals(2, quickMoreFilled(form, quick("equal", listOf("u2"))))
    }

    @Test
    fun theQuickEntrySaysThatNobodyIsChosenAndThatItIsNotShared() {
        assertEquals("Bezahlt von dir, niemand ausgewählt", quickMoreSummary(quickForm.copy(participants = emptyList()), quick("unchosen")))
        assertEquals(
            "Bezahlt von dir, nicht geteilt",
            quickMoreSummary(quickForm.copy(participants = emptyList(), notShared = true), quick("none")),
        )
        assertEquals("Bezahlt von dir, individuell geteilt", quickMoreSummary(quickForm.copy(splitCustom = true), quick("book_default")))
    }

    @Test
    fun theQuickEntryCountsTheRestOfTheSection() {
        val form = quickForm.copy(date = "2026-12-16", payee = "Muster AG", title = "Wocheneinkauf")
        assertEquals(3, quickMoreFilled(form, quick("book_default")))
        assertEquals(1, quickMoreFilled(quickForm.copy(splitCustom = true), quick("book_default")))
        assertEquals(0, quickMoreFilled(quickForm.copy(payee = "  ", title = " "), quick("book_default")))
    }

    private val settlement =
        SettlementForm(
            fromUserId = "u2",
            toUserId = "u1",
            amount = "10",
            currency = "CHF",
            date = "2026-12-17",
            bookId = "",
        )

    @Test
    fun aNewPaymentStartsWithNothingInTheSection() {
        assertEquals(0, settlementMoreFilled(settlement, "CHF", "2026-12-17", ""))
    }

    @Test
    fun thePaymentCountsBookCurrencyDateAndNoteWhenTheyAreNotTheStart() {
        val form = settlement.copy(bookId = "b2", currency = "EUR", date = "2026-12-01", note = "Ferien")
        assertEquals(4, settlementMoreFilled(form, "CHF", "2026-12-17", ""))
        assertEquals(3, settlementMoreFilled(form, "CHF", "2026-12-17", "b2"))
        assertEquals(0, settlementMoreFilled(settlement.copy(note = "   "), "CHF", "2026-12-17", ""))
    }

    @Test
    fun thePaymentSaysWhichBooksItCountsIn() {
        val books = listOf(book("b1", "Haushalt"), book("b2", "Ferien"))
        assertEquals("Gilt für alle Bücher", settlementMoreSummary("", books))
        assertEquals("Gilt im Buch «Ferien»", settlementMoreSummary("b2", books))
    }

    @Test
    fun aNewBookStartsWithNothingInTheSection() {
        assertEquals(0, bookMoreFilled(BookForm()))
        assertEquals("Nach Eigentum geteilt", bookMoreSummary(BookForm()))
    }

    @Test
    fun theBookSplitIsMeasuredAgainstWhatTheKindOfBookStartsWith() {
        assertEquals(1, bookMoreFilled(BookForm(defaultSplitMode = "equal")))
        assertEquals(0, bookMoreFilled(BookForm(defaultSplitMode = "equal", ownPeople = true)))
        assertEquals(1, bookMoreFilled(BookForm(defaultSplitMode = "none", ownPeople = true)))
        assertEquals("Gleich unter allen geteilt", bookMoreSummary(BookForm(defaultSplitMode = "equal")))
        assertEquals("Nicht geteilt", bookMoreSummary(BookForm(defaultSplitMode = "none")))
    }

    @Test
    fun theBookCountsTheSymbolAndTheTaxSwitch() {
        assertEquals(2, bookMoreFilled(BookForm(icon = "home", taxRelevant = true)))
        assertEquals("Nach Eigentum geteilt, steuerrelevant", bookMoreSummary(BookForm(taxRelevant = true)))
    }
}
