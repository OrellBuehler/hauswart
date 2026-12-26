package ch.orellbuehler.hauswart.android.reminders

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ch.orellbuehler.hauswart.android.MainActivity
import ch.orellbuehler.hauswart.android.R
import ch.orellbuehler.hauswart.feature.reminders.PlannedReminder
import ch.orellbuehler.hauswart.feature.reminders.REMINDER_DONE
import ch.orellbuehler.hauswart.feature.reminders.REMINDER_TOMORROW
import ch.orellbuehler.hauswart.feature.reminders.ReminderSync
import ch.orellbuehler.hauswart.i18n.tr

/** What a reminder says and where tapping it leads; travels in the extras of the alarm. */
data class ReminderContent(
    val id: String,
    val title: String,
    val body: String,
    val linkKind: String,
    val linkId: String?,
    /** The buttons (`REMINDER_DONE`, `REMINDER_TOMORROW`); only the reminder of one task, whose title is [body], has any. */
    val actions: List<String> = emptyList(),
    val occurrenceKey: String? = null,
)

internal fun PlannedReminder.content() = ReminderContent(id, title, body, link.kind, link.id, actions, occurrenceKey)

/** Posts the notification of a reminder. Its own channel, so that the person can mute reminders without muting anything else. */
object ReminderNotifier {
    const val CHANNEL_ID = "reminders"

    @SuppressLint("MissingPermission")
    fun show(
        context: Context,
        content: ReminderContent,
    ) {
        val manager = NotificationManagerCompat.from(context)
        // Covers the POST_NOTIFICATIONS permission and the switch in the system settings.
        if (!manager.areNotificationsEnabled()) return
        ensureChannel(context)
        val open =
            Intent(context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra(MainActivity.EXTRA_LINK_KIND, content.linkKind)
                .putExtra(MainActivity.EXTRA_LINK_ID, content.linkId)
        val tap =
            PendingIntent.getActivity(
                context,
                content.id.hashCode(),
                open,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        val builder =
            NotificationCompat
                .Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_reminder)
                .setContentTitle(content.title)
                .setContentText(content.body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(content.body))
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(tap)
        content.linkId?.let { taskId ->
            if (content.actions.isNotEmpty()) {
                builder.addExtras(
                    Bundle().apply {
                        putString(EXTRA_TASK_ID, taskId)
                        putString(EXTRA_OCCURRENCE, content.occurrenceKey)
                    },
                )
            }
            content.actions.forEach { action ->
                val label =
                    when (action) {
                        REMINDER_DONE -> tr("task_complete")
                        REMINDER_TOMORROW -> tr("snooze_tomorrow")
                        else -> return@forEach
                    }
                builder.addAction(0, label, ReminderActionReceiver.intent(context, action, content, taskId))
            }
        }
        manager.notify(content.id.hashCode(), builder.build())
    }

    /** Takes the notifications of tasks away for which [gone] (task, occurrence) holds: they are settled, a button on them would do it twice. */
    fun removeTasks(
        context: Context,
        gone: (taskId: String, occurrenceKey: String?) -> Boolean,
    ) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.activeNotifications
            .filter {
                val extras = it.notification.extras
                val taskId = extras.getString(EXTRA_TASK_ID)
                taskId != null && gone(taskId, extras.getString(EXTRA_OCCURRENCE))
            }.forEach { manager.cancel(it.id) }
    }

    private const val EXTRA_TASK_ID = "hauswart_task_id"
    private const val EXTRA_OCCURRENCE = "hauswart_occurrence"

    /** The system id of the notification that says the session ended; it is the only one that stays when everything else is cancelled. */
    val SESSION_ENDED_NOTIFICATION_ID = ReminderSync.SESSION_ENDED_ID.hashCode()

    fun cancelSessionEnded(context: Context) {
        NotificationManagerCompat.from(context).cancel(SESSION_ENDED_NOTIFICATION_ID)
    }

    /** Creates the channel (again: this also renames it after a change of language). */
    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, tr("m_reminder_channel"), NotificationManager.IMPORTANCE_DEFAULT))
    }
}
