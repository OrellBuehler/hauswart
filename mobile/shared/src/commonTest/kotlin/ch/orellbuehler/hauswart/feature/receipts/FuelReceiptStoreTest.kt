package ch.orellbuehler.hauswart.feature.receipts

import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.feature.costs.costBook
import ch.orellbuehler.hauswart.feature.costs.page
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.outbox.pendingRowOf
import ch.orellbuehler.hauswart.feature.vehicles.vehicleJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.OutboxItem
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.rejectionTextOf
import ch.orellbuehler.hauswart.testing.Recorded
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The fields of a multipart request by name; the file is listed with its bytes. */
internal fun Recorded.formFields(): Map<String, String> {
    val boundary = body.substringBefore("\r\n")
    return body
        .split(boundary)
        .filter { "\r\n\r\n" in it }
        .associate { part ->
            val name =
                Regex("name=\"?([A-Za-z]+)\"?")
                    .find(part.substringBefore("\r\n\r\n"))
                    ?.groupValues
                    ?.get(1)
                    .orEmpty()
            name to part.substringAfter("\r\n\r\n").removeSuffix("\r\n")
        }
}

class FuelReceiptStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val extra = mutableListOf<TestApp>()

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() {
        extra.forEach { it.app.background.cancel() }
        server.close()
    }

    private val estate = assetJson("a1", "Kombi", kind = "vehicle", plate = "ZH 123456", odometer = 45200.0)
    private val van = assetJson("a2", "Bus", kind = "vehicle", plate = "ZH 654321")
    private val drill = assetJson("d1", "Bohrer")
    private val sold = assetJson("a9", "Alt", kind = "vehicle", archived = true)

    private val postPath = "/api/v1/ai-tasks"

    private fun serve(
        vararg cars: String = arrayOf(estate),
        features: List<String>? = listOf("fuelReceipts"),
        fuelType: String = "petrol",
    ) {
        server.household(features = features)
        server.on("GET", "/api/v1/cost-books", page(costBook("b1", "Haushalt"), costBook("b2", "Auto")))
        server.on("GET", "/api/v1/assets", page(*cars, drill, sold))
        server.on("GET", "/api/v1/assets/a1/vehicle", vehicleJson(fuelType = fuelType))
        server.on("GET", "/api/v1/assets/a2/vehicle", vehicleJson(unit = "mi", odometer = null, fuelType = "diesel"))
    }

    private suspend fun store(from: String? = null): ReceiptSubmitStore =
        ReceiptSubmitStore(app, from).also { s -> s.await { !it.loading } }

    private suspend fun ReceiptSubmitStore.send(form: ReceiptForm) {
        submit(form)
        await { !it.saving }
    }

    private fun ReceiptSubmitStore.photo(name: String = "beleg.jpg") = pickFile(name, "image/jpeg", byteArrayOf(1, 2, 3))

    private fun posts() = server.requestsTo("POST", postPath)

    private fun accept() = server.on("POST", postPath, task("t7"), HttpStatusCode.Created)

    private fun refuse(details: String = "null") =
        server.onError("POST", postPath, HttpStatusCode.BadRequest, "invalid_request", "Invalid request", details)

    private fun fieldRefusal(
        field: String,
        extra: String = "",
    ) = """{"body":{"formErrors":[],"fieldErrors":{"$field":["English words of the server"]}}$extra}"""

    private fun readingRefusal(
        code: String,
        value: Int,
    ) = fieldRefusal("odometer", ""","code":"$code","field":"odometer","reading":{"value":$value,"date":"2026-01-02"}""")

    private fun fuelForm(
        odometer: String = "45300",
        fuelDate: String = "",
    ) = ReceiptForm(kind = RECEIPT_KIND_FUEL, odometer = odometer, fuelDate = fuelDate)

    @Test
    fun anOlderServerKeepsTheFormAsItWasAndSendsNoNewField() =
        runTest {
            serve(features = listOf("sync", "idempotency"))
            accept()
            val store = store(from = "a1")
            val view = store.view(fuelForm())
            assertFalse(view.fuel)
            assertEquals(RECEIPT_KIND_PLAIN, view.kind)
            assertTrue(view.kinds.isEmpty())
            assertTrue(store.value.cars.isEmpty())
            store.photo()
            store.send(fuelForm().copy(assetId = "d1", note = "Tanken"))
            assertEquals(setOf("note", "assetId", "idempotencyKey", "file"), posts().single().formFields().keys)
            assertEquals("d1", posts().single().formFields()["assetId"])
            assertEquals(tr("quick_receipt_sent_toast"), store.value.sentText)
            assertTrue(server.requestsTo("GET", "/api/v1/assets/a1/vehicle").isEmpty())
            store.close()
        }

    @Test
    fun aHouseholdWithoutACarInUseHasNoChoice() =
        runTest {
            serve(cars = emptyArray())
            val store = store()
            assertTrue(store.view(ReceiptForm()).kinds.isEmpty())
            assertFalse(store.view(fuelForm()).fuel)
            store.close()
        }

    @Test
    fun theOnlyCarIsChosenAndItsReadingIsOnlyAHint() =
        runTest {
            serve()
            val store = store()
            assertFalse(store.view(ReceiptForm()).fuel)
            assertEquals(
                listOf(tr("quick_receipt_kind_receipt"), tr("fuel_receipt_kind")),
                store.view(ReceiptForm()).kinds.map { it.label },
            )
            val view = store.view(ReceiptForm(kind = RECEIPT_KIND_FUEL))
            assertTrue(view.fuel)
            assertEquals("a1", view.vehicleId)
            assertEquals(listOf("a1"), view.vehicles.map { it.value })
            assertEquals(tr("vehicle_odometer_value", "unit" to "km"), view.odometerLabel)
            assertEquals(tr("vehicle_odometer_latest", "value" to "45'200 km", "date" to "01.10.2026"), view.odometerHint)
            assertEquals(tr("fuel_full_tank"), view.fullTankLabel)
            assertEquals(app.household.today(), view.fuelDate)
            store.close()
        }

    @Test
    fun anElectricCarIsChargedNotFuelled() =
        runTest {
            serve(fuelType = "electric")
            accept()
            val store = store(from = "a1")
            val view = store.view(ReceiptForm())
            assertEquals(tr("fuel_receipt_kind_charge"), view.kinds.last().label)
            assertEquals(tr("fuel_receipt_full_charge"), view.fullTankLabel)
            assertEquals(tr("fuel_receipt_full_charge_hint"), view.fullTankHint)
            store.photo()
            store.send(fuelForm())
            assertEquals(tr("fuel_receipt_sent_toast_charge"), store.value.sentText)
            store.close()
        }

    @Test
    fun withSeveralCarsOneIsChosenUnlessTheFormWasOpenedFromIt() =
        runTest {
            serve(estate, van)
            val store = store()
            val open = store.view(ReceiptForm(kind = RECEIPT_KIND_FUEL))
            assertEquals("", open.vehicleId)
            assertEquals(listOf("", "a1", "a2"), open.vehicles.map { it.value })
            assertEquals(tr("fuel_receipt_vehicle_first"), open.odometerHint)
            val other = store.view(ReceiptForm(kind = RECEIPT_KIND_FUEL, vehicleId = "a2"))
            assertEquals(tr("vehicle_odometer_value", "unit" to "mi"), other.odometerLabel)
            assertEquals(tr("vehicle_odometer_none_hint"), other.odometerHint)
            assertEquals(listOf("a1", "a2"), other.vehicles.map { it.value })
            store.close()

            val fromCar = store(from = "a2")
            val view = fromCar.view(ReceiptForm())
            assertTrue(view.fuel)
            assertEquals("a2", view.vehicleId)
            assertFalse(fromCar.view(ReceiptForm(kind = RECEIPT_KIND_PLAIN)).fuel)
            fromCar.close()
        }

    @Test
    fun aCarThatCannotBeReadIsStillOffered() =
        runTest {
            serve()
            server.onError("GET", "/api/v1/assets/a1/vehicle", HttpStatusCode.InternalServerError, "internal_error")
            val store = store(from = "a1")
            val view = store.view(ReceiptForm())
            assertTrue(view.fuel)
            assertEquals(tr("vehicle_odometer_value", "unit" to "km"), view.odometerLabel)
            assertEquals(tr("vehicle_odometer_latest", "value" to "45'200 km", "date" to "01.10.2026"), view.odometerHint)
            store.close()
        }

    @Test
    fun theFieldsOfAFuelReceiptAreRequiredAndChecked() =
        runTest {
            serve(estate, van)
            val store = store()
            store.submit(ReceiptForm(kind = RECEIPT_KIND_FUEL))
            val empty = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("quick_receipt_required"), empty.fieldErrors["file"])
            assertEquals(tr("fuel_receipt_vehicle_required"), empty.fieldErrors["assetId"])
            assertEquals(tr("m_field_required"), empty.fieldErrors["odometer"])
            assertEquals(tr("form_check_fields"), empty.error)

            store.photo()
            val invalid = tr("vehicle_odometer_invalid", "max" to "10'000'000")
            listOf("viel", "12.1234567", "99999999", "-5").forEach { typed ->
                store.submit(fuelForm(odometer = typed).copy(vehicleId = "a1"))
                assertEquals(mapOf("odometer" to invalid), store.value.fieldErrors, typed)
            }
            val tomorrow = Dates.addDays(app.household.today(), 1)
            store.submit(fuelForm(fuelDate = tomorrow).copy(vehicleId = "a1"))
            assertEquals(mapOf("fuelDate" to tr("vehicle_odometer_date_future")), store.value.fieldErrors)
            store.submit(fuelForm(fuelDate = "gestern").copy(vehicleId = "a1"))
            assertEquals(mapOf("fuelDate" to tr("field_invalid_date")), store.value.fieldErrors)

            store.kindChanged()
            assertTrue(store.value.fieldErrors.isEmpty())
            assertNull(store.value.error)
            assertTrue(posts().isEmpty())
            store.close()
        }

    @Test
    fun aFuelReceiptSendsExactlyItsFields() =
        runTest {
            serve()
            accept()
            val store = store()
            store.photo()
            store.send(
                ReceiptForm(
                    note = " Tanken ",
                    bookId = "b1",
                    assetId = "d1",
                    kind = RECEIPT_KIND_FUEL,
                    odometer = "45'300,5",
                    fullTank = false,
                    fuelDate = "2026-01-05",
                ),
            )
            val fields = posts().single().formFields()
            assertEquals(
                setOf("kind", "note", "bookId", "assetId", "odometer", "fullTank", "fuelDate", "idempotencyKey", "file"),
                fields.keys,
            )
            assertEquals("fuel_receipt", fields["kind"])
            assertEquals("Tanken", fields["note"])
            assertEquals("b1", fields["bookId"])
            assertEquals("a1", fields["assetId"])
            assertEquals("45300.5", fields["odometer"])
            assertEquals("false", fields["fullTank"])
            assertEquals("2026-01-05", fields["fuelDate"])
            assertEquals("t7", store.value.createdId)
            assertEquals(tr("fuel_receipt_sent_toast"), store.value.sentText)
            store.close()
        }

    @Test
    fun theDayAndTheFullTankAreSentWhenNothingWasTouched() =
        runTest {
            serve()
            accept()
            val store = store(from = "a1")
            listOf("95.000" to "95000", "0" to "0", "10000000" to "10000000", "0,000001" to "0.000001").forEach { (typed, sent) ->
                store.photo()
                store.send(ReceiptForm(odometer = typed))
                val fields = posts().last().formFields()
                assertEquals(sent, fields["odometer"], typed)
                assertEquals("true", fields["fullTank"])
                assertEquals(app.household.today(), fields["fuelDate"])
                assertNull(fields["note"])
                assertNull(fields["bookId"])
                store.reset()
            }
            store.close()
        }

    @Test
    fun aPlainReceiptSendsNoFuelFieldWhereFuelReceiptsAreOffered() =
        runTest {
            serve()
            accept()
            val store = store()
            store.photo()
            store.send(ReceiptForm(assetId = "d1", odometer = "45300", fuelDate = "2026-01-05", fullTank = false))
            assertEquals(setOf("assetId", "idempotencyKey", "file"), posts().single().formFields().keys)
            store.close()
        }

    @Test
    fun anotherPhotoTypeCarReadingFillOrDayTakesANewKey() =
        runTest {
            serve(estate, van)
            refuse()
            val store = store()
            store.photo()
            val base = fuelForm(fuelDate = "2026-01-05").copy(vehicleId = "a1")

            suspend fun keyOf(form: ReceiptForm): String {
                store.send(form)
                return posts().last().formFields().getValue("idempotencyKey")
            }
            val first = keyOf(base)
            assertEquals(first, keyOf(base))
            assertEquals(first, keyOf(base.copy(note = "Tanken", bookId = "b1")))
            val changed =
                listOf(
                    base.copy(odometer = "45301"),
                    base.copy(odometer = "45301", fullTank = false),
                    base.copy(fuelDate = "2026-01-04"),
                    base.copy(vehicleId = "a2"),
                    base.copy(kind = RECEIPT_KIND_PLAIN),
                    base,
                )
            val keys = changed.map { keyOf(it) }
            assertEquals(keys.size + 1, (keys + first).toSet().size)
            val last = keys.last()
            assertEquals(last, keyOf(base))
            store.photo("zweite.jpg")
            assertNotEquals(last, keyOf(base))
            store.close()
        }

    @Test
    fun aReadingThatDoesNotFitNamesItsNeighbourAtTheOdometer() =
        runTest {
            serve()
            val store = store(from = "a1")
            store.photo()

            refuse(readingRefusal("lower_than_previous", 45400))
            store.send(fuelForm())
            assertEquals(
                tr("vehicle_odometer_refused_lower", "value" to "45'400 km", "date" to "02.01.2026") + " " +
                    tr("fuel_receipt_day_older"),
                store.value.fieldErrors["odometer"],
            )
            assertEquals(tr("form_check_fields"), store.value.error)
            assertEquals(setOf("odometer"), store.value.fieldErrors.keys)

            refuse(readingRefusal("higher_than_next", 45100))
            store.send(fuelForm())
            assertEquals(
                tr("vehicle_odometer_refused_higher", "value" to "45'100 km", "date" to "02.01.2026") + " " +
                    tr("fuel_receipt_day_newer"),
                store.value.fieldErrors["odometer"],
            )
            assertNull(store.value.createdId)
            assertTrue(
                app.outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun otherRefusedFieldsAreSaidInTheAppsLanguage() =
        runTest {
            serve()
            val store = store(from = "a1")
            store.photo()
            val cases =
                listOf(
                    "assetId" to tr("fuel_receipt_vehicle_gone"),
                    "bookId" to tr("quick_receipt_book_closed"),
                    "fuelDate" to tr("vehicle_odometer_date_future"),
                    "odometer" to tr("vehicle_odometer_invalid", "max" to "10'000'000"),
                )
            cases.forEach { (field, text) ->
                refuse(fieldRefusal(field))
                store.send(fuelForm())
                assertEquals(mapOf(field to text), store.value.fieldErrors)
                assertEquals(tr("form_check_fields"), store.value.error)
            }
            refuse(fieldRefusal("assetId"))
            store.send(ReceiptForm(kind = RECEIPT_KIND_PLAIN, assetId = "d1"))
            assertEquals(mapOf("assetId" to tr("quick_receipt_device_gone")), store.value.fieldErrors)
            store.close()
        }

    private fun queued(): OutboxItem =
        app.outbox.state.value.items
            .single()

    private suspend fun queue(form: ReceiptForm): OutboxItem {
        val store = store(from = "a1")
        store.photo()
        server.offline = true
        store.submit(form)
        store.await { it.queued }
        store.close()
        server.offline = false
        return queued()
    }

    private fun restart(): TestApp {
        app.background.cancel()
        return TestApp(server.settings, server.secure, server.offlineDirectory).also { extra += it }
    }

    @Test
    fun aQueuedFuelReceiptIsSentLaterWithWhatItWasEnteredWith() =
        runTest {
            serve()
            val item = queue(fuelForm(fuelDate = "2026-01-05").copy(fullTank = false, note = "Tanken"))
            assertEquals("receipt", item.kind)
            val row = pendingRowOf(app, item, app.outbox.state.value)
            assertEquals(tr("fuel_receipt_kind"), row.title)
            assertEquals("Kombi · 45'300 km · 05.01. · Tanken", row.meta)

            val again = restart()
            again.on("POST", postPath, """{"id":"t1"}""", HttpStatusCode.Created)
            again.app.outbox.sendNow()
            again.awaitRequest("POST", postPath)
            again.app.outbox.state
                .awaitValue { it.items.isEmpty() }
            val fields = again.requestsTo("POST", postPath).single().formFields()
            assertEquals(
                setOf("kind", "note", "assetId", "odometer", "fullTank", "fuelDate", "idempotencyKey", "file"),
                fields.keys,
            )
            assertEquals("fuel_receipt", fields["kind"])
            assertEquals("a1", fields["assetId"])
            assertEquals("45300", fields["odometer"])
            assertEquals("false", fields["fullTank"])
            assertEquals("2026-01-05", fields["fuelDate"])
            assertEquals(item.key, fields["idempotencyKey"])
        }

    @Test
    fun aQueuedFuelReceiptKeepsTheDayItWasMadeOn() =
        runTest {
            serve()
            val today = Dates.today("Europe/Zurich")
            val item = queue(fuelForm())
            assertEquals(today, item.receipt?.fuel?.date)
        }

    @Test
    fun aRefusedQueuedFuelReceiptSaysWhyInTheAppsLanguage() =
        runTest {
            serve()
            queue(fuelForm(fuelDate = "2026-01-05"))
            refuse(readingRefusal("lower_than_previous", 45400))
            app.outbox.sendNow()
            app.outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED && it.sending.isEmpty() }
            val refusal =
                tr("vehicle_odometer_refused_lower", "value" to "45'400 km", "date" to "02.01.2026") + " " +
                    tr("m_outbox_receipt_again")
            assertEquals(refusal, rejectionTextOf(queued()))
            val row = pendingRowOf(app, queued(), app.outbox.state.value)
            assertEquals(tr("m_outbox_rejected", "message" to refusal), row.status)

            refuse(fieldRefusal("assetId"))
            app.outbox.retry(queued().id)
            app.outbox.sendNow()
            app.outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED && it.sending.isEmpty() }
            assertEquals(tr("fuel_receipt_vehicle_gone") + " " + tr("m_outbox_receipt_again"), rejectionTextOf(queued()))
        }

    @Test
    fun withoutAConnectionTheKeptHouseholdDecidesWhetherItIsOffered() =
        runTest {
            serve()
            store(from = "a1").close()

            val again = restart()
            again.offline = true
            val store = ReceiptSubmitStore(again.app, "a1")
            store.await { !it.loading }
            assertNotNull(store.value.offlineText)
            val view = store.view(ReceiptForm())
            assertTrue(view.fuel)
            assertEquals("a1", view.vehicleId)
            store.pickFile("beleg.jpg", "image/jpeg", byteArrayOf(1, 2, 3))
            store.submit(fuelForm(fuelDate = "2026-01-05"))
            store.await { it.queued }
            val fuel =
                again.app.outbox.state.value.items
                    .single()
                    .receipt
                    ?.fuel
            assertEquals("45300" to "2026-01-05", fuel?.odometer to fuel?.date)
            store.close()
        }

    private fun task(
        id: String,
        kind: String = "receipt",
        status: String = "pending",
        assetId: String? = null,
        assetName: String? = null,
        fuel: String = "null",
        result: String = "null",
    ): String {
        fun String?.q() = if (this == null) "null" else "\"$this\""
        return """{"id":"$id","kind":"$kind","status":"$status","note":null,"createdByUserId":"u1","createdByName":"Anna","attachment":null,
            "bookId":"b2","bookName":"Auto","assetId":${assetId.q()},"assetName":${assetName.q()},"fuel":$fuel,"claim":null,"bookedSoFar":[],
            "result":$result,"dismissReason":null,"completedAt":null,"completedVia":null,"completedByUserId":null,"completedByName":null,
            "createdAt":"2026-11-01T10:00:00.000Z","updatedAt":"2026-11-01T10:00:00.000Z"}"""
    }

    private fun fill(
        fullTank: Boolean = true,
        unit: String = "km",
    ) = """{"odometer":45300.0,"odometerUnit":"$unit","fullTank":$fullTank,"date":"2026-01-05"}"""

    private fun result(
        costs: String = "",
        fills: String = "",
    ) = """{"createdCostIds":[$costs],"createdFuelLogIds":[$fills],"note":null,"costs":[]}"""

    private suspend fun rows(vararg tasks: String): List<ReceiptRowView> {
        server.on("GET", "/api/v1/ai-tasks/count", """{"count":0}""")
        server.on("GET", "/api/v1/ai-tasks", """{"items":[${tasks.joinToString(",")}],"nextCursor":null}""")
        val store = ReceiptsStore(app, "done")
        val rows = store.await { !it.loading }.rows
        store.close()
        return rows
    }

    @Test
    fun aFuelReceiptInTheQueueShowsItsCarReadingAndDay() =
        runTest {
            serve()
            val (full, plain) =
                rows(
                    task("t1", kind = "fuel_receipt", assetId = "a1", assetName = "Kombi", fuel = fill()),
                    task("t2", assetId = "d1", assetName = "Bohrer"),
                )
            assertEquals(tr("fuel_receipt_kind"), full.kindLabel)
            assertEquals("Kombi · 45'300 km", full.fuelCar)
            assertEquals(tr("receipts_fuel_date", "date" to "05.01.2026") + " · " + tr("fuel_full_tank"), full.fuelFill)
            assertEquals(tr("receipts_hint_book", "name" to "Auto"), full.hints)
            assertNull(plain.kindLabel)
            assertNull(plain.fuelCar)
            assertNull(plain.fuelFill)
            assertEquals(
                tr("receipts_hint_book", "name" to "Auto") + " · " + tr("receipts_hint_asset", "name" to "Bohrer"),
                plain.hints,
            )
        }

    @Test
    fun aChargeAndADeletedCarAreNamedAsSuch() =
        runTest {
            serve(fuelType = "electric")
            val (charge, gone) =
                rows(
                    task("t1", kind = "fuel_receipt", assetId = "a1", assetName = "Kombi", fuel = fill(fullTank = false)),
                    task("t2", kind = "fuel_receipt", fuel = fill(unit = "mi")),
                )
            assertEquals(tr("fuel_receipt_kind_charge"), charge.kindLabel)
            assertEquals(
                tr("receipts_fuel_date", "date" to "05.01.2026") + " · " + tr("fuel_receipt_partial_charge"),
                charge.fuelFill,
            )
            assertEquals(tr("fuel_receipt_kind"), gone.kindLabel)
            assertEquals(tr("receipts_fuel_car_gone") + " · 45'300 mi", gone.fuelCar)
        }

    @Test
    fun aFreeFillIsNoLostEntry() =
        runTest {
            serve()
            val (free, lost) =
                rows(
                    task("t1", kind = "fuel_receipt", status = "done", fuel = fill(), result = result(fills = "\"f1\"")),
                    task("t2", status = "done", result = result(costs = "\"e1\"")),
                )
            assertEquals(tr("receipts_fuel_no_cost"), free.resultGone)
            assertEquals(tr("receipts_result_gone"), lost.resultGone)
            assertNotNull(free.resultTitle)
        }
}
