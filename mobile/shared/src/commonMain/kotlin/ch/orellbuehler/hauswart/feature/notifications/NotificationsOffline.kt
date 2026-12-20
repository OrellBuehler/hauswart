package ch.orellbuehler.hauswart.feature.notifications

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.NotificationsListResponse
import ch.orellbuehler.hauswart.api.generated.NotificationsUnreadCountResponse
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf

/**
 * What the notifications keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`): the first page of the
 * list (all, and only the unread ones) and the number of unread ones, which the home screen shows too. "More" needs the server.
 */
internal object NotificationKeys : KeyGroup() {
    val LIST = key("notifications.list", NotificationsListResponse.serializer())
    val UNREAD_LIST = key("notifications.list.unread", NotificationsListResponse.serializer())
    val UNREAD_COUNT = key("notifications.unread", NotificationsUnreadCountResponse.serializer())
}

/** How many notifications a page holds. */
internal const val NOTIFICATIONS_PAGE = 30L

internal fun notificationsKeyOf(onlyUnread: Boolean) = if (onlyUnread) NotificationKeys.UNREAD_LIST else NotificationKeys.LIST

/** The first page of the person's notifications, [onlyUnread] or all. */
internal suspend fun fetchNotificationsPage(
    app: HauswartApp,
    onlyUnread: Boolean,
): NotificationsListResponse = app.api.notifications.notificationsList(limit = NOTIFICATIONS_PAGE, unread = if (onlyUnread) true else null)

internal suspend fun fetchUnreadCount(app: HauswartApp): NotificationsUnreadCountResponse = app.api.notifications.notificationsUnreadCount()

internal val NOTIFICATIONS_SOURCE =
    ReplicaSource(
        name = "notifications",
        topics = setOf("notifications"),
        keys = keysOf(NotificationKeys.LIST, NotificationKeys.UNREAD_LIST, NotificationKeys.UNREAD_COUNT),
    ) {
        keep(NotificationKeys.LIST, fetchNotificationsPage(app, onlyUnread = false))
        keep(NotificationKeys.UNREAD_LIST, fetchNotificationsPage(app, onlyUnread = true))
        keep(NotificationKeys.UNREAD_COUNT, fetchUnreadCount(app))
    }
