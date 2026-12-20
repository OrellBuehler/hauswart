package ch.orellbuehler.hauswart.feature.dashboard

import ch.orellbuehler.hauswart.api.generated.Dashboard
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf

/**
 * What the home screen keeps for reading without a connection (see `OfflineReads` and `offline/Replica.kt`): the dashboard as the
 * server worked it out. It is a derived answer without a topic of its own: it follows the tasks, defects, devices (warranties),
 * spare parts (the order list) and costs, and is fetched again when any of them moves (`.claude/rules/sync.md`). The number of
 * unread notifications is the notifications' key. Read offline, it shows the day it was worked out on, which the "Stand" line says.
 */
internal object DashboardKeys : KeyGroup() {
    val DASHBOARD = key("dashboard", Dashboard.serializer())
}

internal val DASHBOARD_SOURCE =
    ReplicaSource(
        name = "dashboard",
        topics = setOf("tasks", "defects", "assets", "parts", "costs"),
        keys = keysOf(DashboardKeys.DASHBOARD),
    ) {
        keep(DashboardKeys.DASHBOARD, app.api.dashboard.dashboard())
    }
