package ch.orellbuehler.hauswart.android.reminders

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import ch.orellbuehler.hauswart.android.HauswartApplication
import ch.orellbuehler.hauswart.feature.reminders.PressedReminder

/** A button of a task's reminder was pressed ("Erledigt", "Morgen"): does it without opening the app. */
class ReminderActionReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        val action = intent.getStringExtra(EXTRA_ACTION) ?: return
        val content = ReminderReceiver.contentOf(intent) ?: return
        val taskId = content.linkId ?: return
        val pending = goAsync()
        (context.applicationContext as HauswartApplication).reminders.act(
            action,
            PressedReminder(taskId, content.body, content.occurrenceKey, content.actions),
        ) { pending.finish() }
    }

    companion object {
        private const val EXTRA_ACTION = "reminder_action"

        fun intent(
            context: Context,
            action: String,
            content: ReminderContent,
            taskId: String,
        ): PendingIntent {
            val intent =
                ReminderReceiver
                    .put(Intent(context, ReminderActionReceiver::class.java), content)
                    .putExtra(EXTRA_ACTION, action)
                    // Extras do not tell two pending intents apart, the address does.
                    .setData(Uri.fromParts("hauswart-reminder", "$action/$taskId", null))
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
