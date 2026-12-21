package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.api.generated.Vehicle
import ch.orellbuehler.hauswart.offline.KeyGroup

/**
 * What the screens that read a vehicle keep for reading without a connection (see `offline/Replica.kt`). The vehicle screens
 * themselves are not converted yet; only the vehicle that the dialog of an odometer task reads is here, and it is kept current by
 * the source of the task dialogs (`feature/tasks/TasksOffline.kt`), which knows which vehicles tasks count.
 */
internal object VehicleKeys : KeyGroup() {
    val DETAIL = family("vehicles.detail.", Vehicle.serializer())
}

internal fun vehicleKey(vehicleId: String) = VehicleKeys.DETAIL.of(vehicleId)
