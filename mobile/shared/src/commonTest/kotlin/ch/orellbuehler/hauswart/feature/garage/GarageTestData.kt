package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.json
import ch.orellbuehler.hauswart.feature.inventory.noteJson
import ch.orellbuehler.hauswart.feature.inventory.taskJson
import ch.orellbuehler.hauswart.feature.vehicles.fuelLogJson
import ch.orellbuehler.hauswart.feature.vehicles.page
import ch.orellbuehler.hauswart.feature.vehicles.statsJson
import ch.orellbuehler.hauswart.feature.vehicles.tireSetJson
import ch.orellbuehler.hauswart.feature.vehicles.vehicleJson
import ch.orellbuehler.hauswart.testing.TestApp

internal fun carJson(
    id: String = "c1",
    name: String = "Testwagen",
    archived: Boolean = false,
    plate: String? = "ZH 123456",
    odometer: Double? = 45200.0,
): String = assetJson(id, name, kind = "vehicle", archived = archived, plate = plate ?: "", odometer = odometer)

internal fun policyJson(
    id: String,
    deadline: String? = "2099-09-30",
    archived: Boolean = false,
    title: String = "Motorfahrzeug $id",
): String =
    """{"id":"$id","title":"$title","type":"motor_full_casco","insurerContactId":null,"insurerName":"Example Insurance","policyNumber":null,
        "premiumMinor":7000,"currency":"CHF","premiumPeriod":"monthly","annualPremiumMinor":84000,"deductibleMinor":null,"startDate":"2024-01-01",
        "endDate":null,"renewal":"auto","cancellationNoticeMonths":3,"cancellationDeadline":${deadline.json()},"assistancePhone":null,
        "showOnEmergency":false,"notes":null,"assets":[{"id":"c1","name":"Testwagen","kind":"vehicle"}],"reminderTaskId":null,"commentCount":0,
        "archivedAt":${if (archived) "\"2026-02-01T00:00:00.000Z\"" else "null"},
        "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"""

internal fun appointmentJson(id: String): String =
    """{"id":"$id","title":"Service","notes":null,"location":null,"allDay":true,"startsAt":null,"endsAt":null,"startDate":"2099-03-01",
        "endDate":"2099-03-01","taskId":null,"taskTitle":null,"occurrenceKey":null,"assetId":"c1","assetName":"Testwagen","contactId":null,
        "contactName":null,"status":"planned","commentCount":0,"createdByUserId":null,
        "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"""

/**
 * What a car of the Garage needs from the server, every list as the server would answer it for car `c1`. With
 * [olderServer] the assets list ignores `parentAssetId` and answers every asset ([unrelated] ones included).
 */
internal fun TestApp.carServer(
    car: String = carJson(),
    tasks: List<String> = emptyList(),
    accessories: List<String> = emptyList(),
    sets: List<String> = emptyList(),
    fills: List<String> = emptyList(),
    policies: List<String> = emptyList(),
    notes: List<String> = emptyList(),
    appointments: List<String> = emptyList(),
    bills: List<String> = emptyList(),
    unrelated: List<String> = emptyList(),
    olderServer: Boolean = false,
) {
    household()
    on("GET", "/api/v1/assets/c1", car)
    on("GET", "/api/v1/assets/c1/vehicle", vehicleJson())
    on("GET", "/api/v1/tasks", page(*tasks.toTypedArray()))
    on("GET", "/api/v1/appointments", page(*appointments.toTypedArray()))
    on("GET", "/api/v1/assets/c1/tire-sets", page(*sets.toTypedArray()))
    on("GET", "/api/v1/assets/c1/fuel-logs", page(*fills.toTypedArray()))
    on("GET", "/api/v1/assets/c1/vehicle/stats", statsJson())
    on("GET", "/api/v1/assets/c1/insurance-policies", page(*policies.toTypedArray()))
    on("GET", "/api/v1/assets/c1/notes", page(*notes.toTypedArray()))
    // the list of assets: without the filter every asset, with it (a server that has it) only the car's accessories
    on("GET", "/api/v1/assets", page(car, *accessories.toTypedArray(), *unrelated.toTypedArray()))
    if (!olderServer) onQuery("GET", "/api/v1/assets", "parentAssetId=c1", page(*accessories.toTypedArray()))
    on("GET", "/api/v1/costs", page(*bills.toTypedArray()))
}

internal fun serviceTaskJson(status: String): String =
    taskJson(
        "t1",
        status,
        dueDate = "2099-06-01",
        assetId = "c1",
        title =
            ch.orellbuehler.hauswart.feature.vehicles
                .templateTitle("service"),
    )

internal fun mountedWinterSet(): String = tireSetJson("s1", season = "winter", mounted = true, tread = 6.5)

internal fun aFill(): String = fuelLogJson("f1", date = "2026-10-01")

internal fun aBill(id: String = "k1"): String =
    costEntry(
        id,
        title = "Service Beispiel-Garage",
        amountMinor = 48000,
        category = "maintenance",
        assetId = "c1",
        assetName = "Testwagen",
        date = "2026-11-12",
    )

internal fun anOpenNote(): String = noteJson("n1", "Bremsen quietschen")
