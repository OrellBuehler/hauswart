package ch.orellbuehler.hauswart.feature.emergency

import ch.orellbuehler.hauswart.api.generated.Emergency
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf

/**
 * What the emergency page keeps for reading without a connection (see `OfflineReads` and `offline/Replica.kt`): `emergency.page` is the
 * answer of `GET /emergency` as it is (the emergency contacts and insurances, the pinned hints of the important devices, the emergency
 * and rules pages). The page is for when things go wrong, so it is one of the first things a copy keeps. The printable sheet (the PDF)
 * is made by the server and needs a connection.
 */
internal object EmergencyKeys : KeyGroup() {
    val PAGE = key("emergency.page", Emergency.serializer())
}

/** One request whenever a token of what the page shows moved (it reads from several areas, so it has no topic of its own). */
internal val EMERGENCY_SOURCE =
    ReplicaSource(
        "emergency",
        setOf("household", "docs", "contacts", "insurance", "assets", "rooms"),
        keysOf(EmergencyKeys.PAGE),
    ) {
        keep(EmergencyKeys.PAGE, app.api.emergency.emergencyGet())
    }
