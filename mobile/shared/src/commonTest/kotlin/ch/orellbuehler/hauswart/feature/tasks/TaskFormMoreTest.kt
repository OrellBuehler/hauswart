package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TaskFormMoreTest {
    private val today = "2026-11-21"

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun reset() {
        I18n.locale = "de"
    }

    private fun fresh() = TaskForm(title = "Filter wechseln", trigger = defaultTriggerForm(TRIGGER_INTERVAL, today))

    @Test
    fun aNewTaskHoldsNothingInTheSectionAndSaysWhenItStarts() {
        val form = fresh()
        assertEquals(0, form.moreFilled(today))
        assertEquals("Erster Termin heute · Ohne Zuständige gehen Erinnerungen an alle", form.moreSummary(today))
    }

    @Test
    fun theSummaryNamesAFutureStartAndDropsTheReminderLineOnceSomeoneIsResponsible() {
        val form =
            fresh().copy(
                assignMode = "fixed",
                assigneeUserIds = listOf("u1"),
                trigger = fresh().trigger.copy(startDate = "2027-01-12"),
            )
        assertEquals("Erster Termin 12.01.2027", form.moreSummary(today))
        assertEquals(1, form.moreFilled(today))
    }

    @Test
    fun aPastStartSaysNothingAboutTheNextDate() {
        val trigger = fresh().trigger.copy(startDate = "2026-01-01")
        val form = fresh().copy(trigger = trigger, assignMode = "rotate", rotationOrder = listOf("u1"))
        assertEquals("", form.moreSummary(today))
        assertEquals(0, form.moreFilled(today))
    }

    @Test
    fun aCalendarRuleSaysWhenItBegins() {
        val calendar = defaultTriggerForm(TRIGGER_CALENDAR, today)
        assertEquals("Beginn heute", calendar.startSummary(today))
        assertEquals("Beginn 01.12.2026", calendar.copy(startDate = "2026-12-01").startSummary(today))
        for (type in listOf(TRIGGER_MIN_PER_PERIOD, TRIGGER_ONE_OFF, TRIGGER_WARRANTY, TRIGGER_COUNTER_DELTA)) {
            assertEquals("", defaultTriggerForm(type, today).startSummary(today), type)
        }
    }

    @Test
    fun theEnglishSummaryReadsTheSame() {
        I18n.locale = "en"
        assertEquals("First due today · With nobody responsible, everyone is reminded", fresh().moreSummary(today))
    }

    @Test
    fun everyFieldInTheSectionCountsOnceWhenItIsNotTheDefault() {
        val form =
            fresh().copy(
                description = "Alle drei Monate",
                category = "filter",
                priority = "high",
                effort = "20",
                expectedCost = "150",
                roomId = "r1",
                notifyMode = "all",
                graceDays = "2",
                dueSoonDays = "10",
                preparations = listOf(PreparationForm("p1", title = "Filter bestellen"), PreparationForm("p2", title = "Eimer")),
                assetId = "a1",
            )
        // Gerät is an essential; the two preparations count as one
        assertEquals(10, form.moreFilled(today))
        assertEquals(0, fresh().copy(description = "   ", graceDays = "0", dueSoonDays = " ").moreFilled(today))
    }

    @Test
    fun theRhythmsExtrasCountPerType() {
        val interval = defaultTriggerForm(TRIGGER_INTERVAL, today)
        assertEquals(0, interval.moreFilled(today))
        assertEquals(3, interval.copy(anchor = "schedule", seasons = listOf(SeasonForm()), startDate = "2026-12-01").moreFilled(today))
        assertEquals(1, interval.copy(autoComplete = listOf(AutoCompleteRuleForm(entityId = "sensor.x"))).moreFilled(today))
        assertEquals(1, defaultTriggerForm(TRIGGER_CALENDAR, today).copy(startDate = "2026-12-01").moreFilled(today))
        assertEquals(2, defaultTriggerForm(TRIGGER_WARRANTY, today).copy(extendedUntil = "2030-01-01", leadDays = "14").moreFilled(today))
        assertEquals(1, defaultTriggerForm(TRIGGER_COUNTER_DELTA, today).copy(orEvery = true).moreFilled(today))
        assertEquals(1, defaultTriggerForm(TRIGGER_COUNTER_DELTA, today).copy(legacyResetDrop = "5").moreFilled(today))
        assertEquals(1, defaultTriggerForm(TRIGGER_STATE_CONDITION, today).copy(estimate = true).moreFilled(today))
        assertEquals(1, defaultTriggerForm(TRIGGER_HA_CALENDAR, today).copy(summaryMatch = "Filter").moreFilled(today))
        assertEquals(0, defaultTriggerForm(TRIGGER_ONE_OFF, today).moreFilled(today))
        assertFalse(defaultTriggerForm(TRIGGER_ONE_OFF, today).hasMore)
        assertTrue(defaultTriggerForm(TRIGGER_MIN_PER_PERIOD, today).hasMore)
    }

    @Test
    fun anErrorInsideTheSectionOpensItAndOneOutsideDoesNot() {
        val inside =
            listOf(
                "descriptionMd",
                "category",
                "effortMinutes",
                "expectedCostMinor",
                "roomId",
                "notifyMode",
                "graceDays",
                "dueSoonDays",
                "prep.p1.title",
                "prep.p1.leadDays",
                "trigger.startDate",
                "trigger.anchor",
                "trigger.seasons.0.unit",
                "trigger.autoComplete.1.to",
                "trigger.extendedUntil",
                "trigger.orEveryEvery",
                "trigger.estimateTarget",
            )
        for (key in inside) {
            assertTrue(TaskEditState(isNew = true, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
        val outside =
            listOf("title", "assetId", "assigneeUserIds", "rotationOrder", "trigger", "trigger.every", "trigger.unit", "trigger.weekdays")
        for (key in outside) {
            assertFalse(TaskEditState(isNew = true, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
        assertFalse(TaskEditState(isNew = true).moreHasError)
    }

    @Test
    fun handingTheTaskToFixedPeopleTicksTheOneUsingTheApp() {
        val people = listOf(ChoiceOption("u1", "Anna"), ChoiceOption("u2", "Ben"))
        val state = TaskEditState(isNew = true, people = people, currentUserId = "u2")
        val fixed = state.withAssignMode(fresh(), "fixed")
        assertEquals("fixed", fixed.assignMode)
        assertEquals(listOf("u2"), fixed.assigneeUserIds)
        val withAnna = fresh().copy(assigneeUserIds = listOf("u1"))
        assertEquals(listOf("u1"), state.withAssignMode(withAnna, "fixed").assigneeUserIds)
        assertTrue(state.withAssignMode(fresh(), "rotate").assigneeUserIds.isEmpty())
        val stranger = state.copy(currentUserId = "u9")
        assertTrue(stranger.withAssignMode(fresh(), "fixed").assigneeUserIds.isEmpty())
        val nobody = state.copy(currentUserId = null)
        assertTrue(nobody.withAssignMode(fresh(), "fixed").assigneeUserIds.isEmpty())
    }
}
