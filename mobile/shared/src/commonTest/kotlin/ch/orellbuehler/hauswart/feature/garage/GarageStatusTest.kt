package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.VehicleStatsConsumptionItem
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.shortDate
import ch.orellbuehler.hauswart.feature.appointments.formatAppointmentStart
import ch.orellbuehler.hauswart.feature.dashboard.TONE_DUE
import ch.orellbuehler.hauswart.feature.dashboard.TONE_MUTED
import ch.orellbuehler.hauswart.feature.dashboard.TONE_OVERDUE
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.decodeAsset
import ch.orellbuehler.hauswart.feature.inventory.decodeTask
import ch.orellbuehler.hauswart.feature.inventory.json
import ch.orellbuehler.hauswart.feature.vehicles.consumptionText
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The cases of `src/lib/garage/status.test.ts`, one for one, in German and in English. */
class GarageStatusTest {
    private val today = "2026-12-02"
    private val timeZone = "Europe/Zurich"

    @AfterTest
    fun german() {
        I18n.locale = "de"
    }

    private fun day(date: String) = shortDate(date, today)

    private fun join(vararg parts: String) = parts.joinToString(" · ")

    private fun task(
        title: String,
        status: String?,
        dueDate: String? = null,
        dueKind: String = "none",
        estimate: String? = null,
        progress: Pair<Double, Double>? = null,
    ): Task {
        val state =
            if (status == null) {
                "null"
            } else {
                """{"status":"$status","dueDate":${dueDate.json()},"dueKind":"$dueKind","occurrenceKey":"k","windowStart":null,
                "progress":${if (progress == null) "null" else """{"current":${progress.first},"target":${progress.second}}"""},
                "estimate":${if (estimate == null) "null" else """{"date":"$estimate","confidence":"low"}"""},"missedCount":0,"reasons":[],
                "currentAssigneeUserId":null,"evaluatedAt":"2026-12-02T08:00:00.000Z"}"""
            }
        return decodeTask(
            """{"id":"$title","title":"$title","descriptionMd":"","category":"maintenance","priority":"normal","effortMinutes":null,
            "assetId":"car","assetName":"Testwagen","roomId":null,"roomName":null,"trigger":{"v":1,"type":"one_off","date":"2027-01-01"},
            "assignMode":"none","assigneeUserId":null,"rotationOrder":[],"rotationStrategy":"fair","notifyMode":"assignee","graceDays":0,
            "dueSoonDays":null,"snoozedUntil":null,"archivedAt":null,"source":"manual","externalSource":null,"externalRef":null,
            "externalUrl":null,"createdBy":null,"commentCount":0,"openNoteCount":0,"nextAppointment":null,
            "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","state":$state}""",
        )
    }

    private val timed = AppointmentStart(allDay = false, startsAt = "2026-12-04T08:00:00.000Z", startDate = null)
    private val allDay = AppointmentStart(allDay = true, startsAt = null, startDate = "2026-12-10")

    private fun startText(a: AppointmentStart) = formatAppointmentStart(a.allDay, a.startsAt, a.startDate, timeZone, today)

    private fun overview(
        tasks: List<Task>,
        appointments: List<AppointmentStart>,
    ) = overviewStatus(tasks, appointments, today, timeZone)

    /** Runs [check] with the messages of both languages. */
    private fun inBoth(check: () -> Unit) {
        for (locale in listOf("de", "en")) {
            I18n.locale = locale
            check()
        }
    }

    @Test
    fun overviewLine() =
        inBoth {
            // an overdue task comes first and the other urgent ones are counted
            assertEquals(
                PartStatus(
                    join(tr("garage_status_task_overdue", "title" to "Service"), tr("garage_status_more", "count" to 2)),
                    TONE_OVERDUE,
                ),
                overview(
                    listOf(
                        task("MFK", "due", today),
                        task("Service", "overdue", "2026-11-20"),
                        task("Vignette", "open", "2026-12-20"),
                    ),
                    listOf(timed),
                ),
            )
            // a task that is due is named, with a warning
            assertEquals(
                PartStatus(tr("garage_status_task_due", "title" to "MFK"), TONE_DUE),
                overview(listOf(task("MFK", "due", today)), emptyList()),
            )
            // a task that is due soon says so
            assertEquals(
                PartStatus(tr("garage_status_task_due_soon", "title" to "Vignette"), TONE_DUE),
                overview(listOf(task("Vignette", "open", "2026-12-20")), emptyList()),
            )
            // an urgent task beats an appointment
            assertEquals(
                PartStatus(tr("garage_status_task_due", "title" to "MFK"), TONE_DUE),
                overview(listOf(task("MFK", "due", today)), listOf(timed)),
            )
            // the next appointment (the first of the list) is worded like a task's badge
            assertEquals(
                PartStatus(tr("garage_status_next_appointment", "when" to startText(timed)), TONE_MUTED),
                overview(listOf(task("Service", "ok", "2027-03-01")), listOf(timed, allDay)),
            )
            // an all-day appointment names its day
            assertEquals(
                PartStatus(tr("garage_status_next_appointment", "when" to startText(allDay)), TONE_MUTED),
                overview(emptyList(), listOf(allDay)),
            )
            // without urgent tasks or appointments the next dated task is shown
            assertEquals(
                PartStatus(tr("garage_status_next_task", "title" to "Vignette", "date" to day("2027-01-31")), TONE_MUTED),
                overview(
                    listOf(
                        task("Vignette", "ok", "2027-01-31", "exact"),
                        task("Service", "ok", "2027-03-01", "exact"),
                    ),
                    emptyList(),
                ),
            )
            // tasks without a date, snoozed ones and tasks the engine has not judged say nothing is due
            assertEquals(
                PartStatus(tr("garage_status_nothing_due"), TONE_MUTED),
                overview(listOf(task("A", "unknown"), task("B", "snoozed"), task("C", null)), emptyList()),
            )
            // no tasks and no appointments says nothing is due
            assertEquals(PartStatus(tr("garage_status_nothing_due"), TONE_MUTED), overview(emptyList(), emptyList()))
        }

    @Test
    fun tiresLine() =
        inBoth {
            val winter = MountedTire("winter", 6.5, false)
            assertEquals(PartStatus(tr("garage_status_tires_none")), tiresStatus(null, 0))
            assertEquals(PartStatus(tr("garage_status_tires_unmounted")), tiresStatus(null, 2))
            assertEquals(
                PartStatus(tr("garage_status_tires_tread", "season" to tr("tire_season_winter"), "depth" to "6.5")),
                tiresStatus(winter, 2),
            )
            assertEquals(
                PartStatus(tr("garage_status_tires_mounted", "season" to tr("tire_season_summer"))),
                tiresStatus(MountedTire("summer", null, false), 2),
            )
            assertEquals(
                PartStatus(
                    tr("garage_status_tires_tread_warning", "season" to tr("tire_season_all_season"), "depth" to "3"),
                    TONE_DUE,
                ),
                tiresStatus(MountedTire("all_season", 3.0, true), 1),
            )
        }

    private fun service(
        task: Task?,
        notes: Int = 0,
        unit: String = "km",
    ) = serviceStatus(task, notes, unit, today)

    @Test
    fun theDistanceToTheServiceRoundsHalfUpLikeTheWeb() =
        inBoth {
            fun inDistance(
                current: Double,
                target: Double,
            ) = service(task("S", "ok", progress = current to target)).text

            // Math.round: .5 goes up, so 0.5 is 1 km and 2.5 is 3 km (half to even would give 0, 2 and 4)
            assertEquals(tr("garage_status_in_distance", "distance" to odometerText(1.0, "km")), inDistance(14999.5, 15000.0))
            assertEquals(tr("garage_status_in_distance", "distance" to odometerText(2.0, "km")), inDistance(98.5, 100.0))
            assertEquals(tr("garage_status_in_distance", "distance" to odometerText(3.0, "km")), inDistance(97.5, 100.0))
            assertEquals(tr("garage_status_in_distance", "distance" to odometerText(5.0, "km")), inDistance(95.5, 100.0))
            assertEquals(tr("garage_status_service_set_up"), inDistance(15000.0, 15000.4))
            assertEquals(tr("garage_status_service_set_up"), inDistance(15000.5, 15000.0))
        }

    @Test
    fun serviceLine() =
        inBoth {
            assertEquals(PartStatus(tr("garage_status_service_none")), service(null))
            assertEquals(
                PartStatus(join(tr("garage_status_service_none"), tr("garage_status_notes", "count" to 2))),
                service(null, 2),
            )
            assertEquals(
                PartStatus(join(tr("garage_status_service_set_up"), tr("garage_status_notes", "count" to 1))),
                service(task("S", null), 1),
            )
            assertEquals(PartStatus(tr("due_overdue"), TONE_OVERDUE), service(task("S", "overdue", "2026-11-01")))
            assertEquals(
                PartStatus(join(tr("due_due"), tr("garage_status_notes", "count" to 3)), TONE_DUE),
                service(task("S", "due", today, progress = 15200.0 to 15000.0), 3),
            )
            assertEquals(
                PartStatus(
                    join(
                        tr("garage_status_in_distance", "distance" to odometerText(4200.0, "km")),
                        tr("garage_status_until", "date" to day("2027-03-12")),
                    ),
                ),
                service(task("S", "ok", "2027-03-12", "exact", progress = 10800.0 to 15000.0)),
            )
            assertEquals(
                PartStatus(
                    join(
                        tr("garage_status_in_distance", "distance" to odometerText(6000.0, "km")),
                        tr("due_estimated_date", "date" to day("2027-02-10")),
                        tr("garage_status_notes", "count" to 1),
                    ),
                ),
                service(task("S", "ok", "2027-12-01", "estimated", estimate = "2027-02-10", progress = 9000.0 to 15000.0), 1),
            )
            assertEquals(
                PartStatus(tr("garage_status_in_distance", "distance" to odometerText(5000.0, "mi"))),
                service(task("S", "ok", progress = 5000.0 to 10000.0), unit = "mi"),
            )
            assertEquals(
                PartStatus(
                    join(
                        tr("due_open"),
                        tr("garage_status_in_distance", "distance" to odometerText(200.0, "km")),
                        tr("garage_status_until", "date" to day("2026-12-20")),
                    ),
                    TONE_DUE,
                ),
                service(task("S", "open", "2026-12-20", "exact", progress = 14800.0 to 15000.0)),
            )
            assertEquals(
                PartStatus(tr("garage_status_until", "date" to day("2027-06-30"))),
                service(task("S", "ok", "2027-06-30", "exact")),
            )
            assertEquals(PartStatus(tr("garage_status_service_set_up")), service(task("S", "ok")))
        }

    private fun average(
        unit: String,
        average: Double?,
    ) = VehicleStatsConsumptionItem(unit = unit, averagePer100 = average, stretchCount = 3, last = emptyList())

    private fun energy(
        fuelType: String?,
        logs: List<FillDay>,
        consumption: List<VehicleStatsConsumptionItem> = emptyList(),
        unit: String = "km",
    ) = energyStatus(fuelType, logs, consumption, unit, today)

    @Test
    fun energyLine() =
        inBoth {
            assertEquals(PartStatus(tr("garage_status_energy_none_fuel")), energy("petrol", emptyList()))
            assertEquals(PartStatus(tr("garage_status_energy_none_charge")), energy("electric", emptyList()))
            assertEquals(
                PartStatus(tr("garage_status_energy_last_fuel", "date" to day("2026-11-15"))),
                energy("diesel", listOf(FillDay("2026-10-01", "l"), FillDay("2026-11-15", "l"), FillDay("2026-11-01", "l"))),
            )
            assertEquals(
                PartStatus(
                    join(
                        tr("garage_status_energy_average", "value" to consumptionText(7.44, "l", "km")),
                        tr("garage_status_energy_last_fuel", "date" to day("2026-11-15")),
                    ),
                ),
                energy("petrol", listOf(FillDay("2026-11-15", "l")), listOf(average("l", 7.44))),
            )
            assertEquals(
                PartStatus(
                    join(
                        tr("garage_status_energy_average", "value" to consumptionText(16.5, "kWh", "km")),
                        tr("garage_status_energy_last_charge", "date" to day("2026-11-20")),
                    ),
                ),
                energy(
                    "plugin_hybrid",
                    listOf(FillDay("2026-11-02", "l"), FillDay("2026-11-20", "kWh")),
                    listOf(average("l", 5.1), average("kWh", 16.5)),
                ),
            )
            assertEquals(
                PartStatus(tr("garage_status_energy_last_fuel", "date" to day("2026-11-15"))),
                energy("petrol", listOf(FillDay("2026-11-15", "l")), listOf(average("l", null))),
            )
            assertEquals(
                PartStatus(
                    join(
                        tr("garage_status_energy_average", "value" to consumptionText(9.0, "l", "mi")),
                        tr("garage_status_energy_last_fuel", "date" to day("2026-11-15")),
                    ),
                ),
                energy("petrol", listOf(FillDay("2026-11-15", "l")), listOf(average("l", 9.0)), unit = "mi"),
            )
        }

    private fun policy(
        deadline: String?,
        archived: Boolean = false,
    ) = PolicyDeadline(archived, deadline)

    private fun policies(vararg list: PolicyDeadline) = papersStatus(list.toList(), today)

    @Test
    fun papersLine() =
        inBoth {
            assertEquals(PartStatus(tr("garage_status_policies_none")), policies())
            assertEquals(PartStatus(tr("garage_status_policies", "count" to 2)), policies(policy(null), policy(null)))
            assertEquals(
                PartStatus(join(tr("garage_status_policies", "count" to 3), tr("garage_status_cancel_by", "date" to day("2027-03-31")))),
                policies(policy("2027-09-30"), policy("2027-03-31"), policy(null)),
            )
            assertEquals(
                PartStatus(join(tr("garage_status_policies", "count" to 2), tr("garage_status_cancel_by", "date" to day("2027-05-31")))),
                policies(policy("2026-11-30"), policy("2027-05-31")),
            )
            assertEquals(
                PartStatus(join(tr("garage_status_policies", "count" to 1), tr("garage_status_cancel_by", "date" to day(today))), TONE_DUE),
                policies(policy(today)),
            )
            assertEquals(
                PartStatus(
                    join(tr("garage_status_policies", "count" to 1), tr("garage_status_cancel_by", "date" to day("2027-01-01"))),
                    TONE_DUE,
                ),
                policies(policy("2027-01-01")),
            )
            assertEquals(
                PartStatus(join(tr("garage_status_policies", "count" to 1), tr("garage_status_cancel_by", "date" to day("2027-01-02")))),
                policies(policy("2027-01-02")),
            )
            assertEquals(
                PartStatus(tr("garage_status_policies", "count" to 1)),
                policies(policy("2026-12-10", archived = true), policy(null)),
            )
        }

    private fun accessory(
        name: String,
        kind: String = "device",
        archived: Boolean = false,
        warrantyUntil: String? = null,
        extended: String? = null,
    ): Asset = decodeAsset(assetJson(name, name, kind = kind, archived = archived, warrantyUntil = warrantyUntil, extended = extended))

    private fun accessories(vararg list: Asset) = accessoriesStatus(list.toList(), today)

    private fun count(count: Int) = tr("garage_accessories_count", "count" to count)

    private fun warranty(
        title: String,
        date: String,
    ) = tr("garage_status_accessories_warranty", "title" to title, "date" to day(date))

    @Test
    fun accessoriesLine() =
        inBoth {
            assertEquals(PartStatus(tr("garage_status_accessories")), accessories())
            assertEquals(PartStatus(count(1)), accessories(accessory("Roof box")))
            assertEquals(PartStatus(count(2)), accessories(accessory("Roof box"), accessory("Child seat")))
            assertEquals(PartStatus(count(1)), accessories(accessory("Roof box"), accessory("Old carrier", archived = true)))
            assertEquals(PartStatus(tr("garage_status_accessories")), accessories(accessory("Old carrier", archived = true)))
            assertEquals(
                PartStatus(join(count(1), warranty("Roof box", "2027-01-15")), TONE_DUE),
                accessories(accessory("Roof box", warrantyUntil = "2027-01-15")),
            )
            assertEquals(
                PartStatus(join(count(3), warranty("Roof box", "2027-01-15")), TONE_DUE),
                accessories(
                    accessory("Carrier", warrantyUntil = "2027-02-20"),
                    accessory("Roof box", warrantyUntil = "2027-01-15"),
                    accessory("Child seat", warrantyUntil = "2027-12-31"),
                ),
            )
            assertEquals(
                PartStatus(join(count(1), warranty("Roof box", "2027-02-01")), TONE_DUE),
                accessories(accessory("Roof box", warrantyUntil = "2026-12-20", extended = "2027-02-01")),
            )
            assertEquals(
                PartStatus(join(count(1), warranty("Roof box", today)), TONE_DUE),
                accessories(accessory("Roof box", warrantyUntil = today)),
            )
            assertEquals(
                PartStatus(join(count(1), warranty("Roof box", "2027-03-02")), TONE_DUE),
                accessories(accessory("Roof box", warrantyUntil = "2027-03-02")),
            )
            assertEquals(PartStatus(count(1)), accessories(accessory("Roof box", warrantyUntil = "2027-03-03")))
            assertEquals(PartStatus(count(1)), accessories(accessory("Roof box", warrantyUntil = "2026-12-01")))
            assertEquals(
                PartStatus(count(1)),
                accessories(accessory("Roof box"), accessory("Old carrier", archived = true, warrantyUntil = "2027-01-15")),
            )
            assertEquals(PartStatus(count(1)), accessories(accessory("Ivy", kind = "plant", warrantyUntil = "2027-01-15")))
        }

    @Test
    fun theWordingIsGermanAndEnglish() {
        I18n.locale = "de"
        assertEquals("Noch kein Service eingerichtet · 2 offene Anliegen", service(null, 2).text)
        assertEquals("Noch keine Reifensätze", tiresStatus(null, 0).text)
        assertEquals("2 Zubehörteile", accessories(accessory("Dachbox"), accessory("Kindersitz")).text)
        assertEquals("Noch kein Zubehör", accessories().text)
        assertEquals("1 Zubehörteil", accessories(accessory("Dachbox")).text)
        I18n.locale = "en"
        assertEquals("No service set up yet · 2 open notes", service(null, 2).text)
        assertEquals("No tire sets yet", tiresStatus(null, 0).text)
        assertEquals("2 accessories", accessories(accessory("Roof box"), accessory("Child seat")).text)
        assertEquals("No accessories yet", accessories().text)
        assertEquals("1 accessory", accessories(accessory("Roof box")).text)
    }

    @Test
    fun theDistanceComesFirstThenTheDateWithTheNumberFormattingOfTheLanguage() {
        val input = task("S", "ok", "2027-03-12", "exact", progress = 10800.0 to 15000.0)
        I18n.locale = "en"
        assertTrue(Regex("^In 4,200 km · by .+2027$").matches(service(input).text), service(input).text)
        I18n.locale = "de"
        assertTrue(Regex("^In 4\\D200 km · bis .+2027$").matches(service(input).text), service(input).text)
    }

    @Test
    fun aCancellationDeadlineWarnsThirtyDaysAhead() {
        assertEquals(30, CANCELLATION_WARNING_DAYS)
    }

    @Test
    fun theNextTaskOfACarInTheList() =
        inBoth {
            assertEquals(PartStatus(tr("due_overdue"), TONE_OVERDUE), nextTaskWhen("overdue", "2026-11-01", false))
            assertEquals(PartStatus(tr("due_due"), TONE_DUE), nextTaskWhen("due", "2026-12-02", false))
            assertEquals(PartStatus(Dates.format("2027-03-12")), nextTaskWhen("ok", "2027-03-12", false))
            assertEquals(
                PartStatus(tr("due_estimated_date", "date" to Dates.format("2027-03-12"))),
                nextTaskWhen("ok", "2027-03-12", true),
            )
            assertEquals(PartStatus(tr("due_unknown")), nextTaskWhen("ok", null, false))
            assertEquals(PartStatus(Dates.format("2027-01-05"), TONE_DUE), nextTaskWhen("open", "2027-01-05", false))
        }
}
