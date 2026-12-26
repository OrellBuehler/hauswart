package ch.orellbuehler.hauswart.android.reminders

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Fires when an alarm of [ReminderScheduler] goes off and posts the reminder. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        contentOf(intent)?.let { ReminderNotifier.show(context, it) }
    }

    companion object {
        /** Puts [content] in the extras of [intent]; [contentOf] reads it back. */
        fun put(
            intent: Intent,
            content: ReminderContent,
        ): Intent =
            intent
                .putExtra(EXTRA_ID, content.id)
                .putExtra(EXTRA_TITLE, content.title)
                .putExtra(EXTRA_BODY, content.body)
                .putExtra(EXTRA_LINK_KIND, content.linkKind)
                .putExtra(EXTRA_LINK_ID, content.linkId)
                .putExtra(EXTRA_ACTIONS, content.actions.toTypedArray())
                .putExtra(EXTRA_OCCURRENCE, content.occurrenceKey)

        fun contentOf(intent: Intent): ReminderContent? =
            ReminderContent(
                id = intent.getStringExtra(EXTRA_ID) ?: return null,
                title = intent.getStringExtra(EXTRA_TITLE).orEmpty(),
                body = intent.getStringExtra(EXTRA_BODY).orEmpty(),
                linkKind = intent.getStringExtra(EXTRA_LINK_KIND).orEmpty(),
                linkId = intent.getStringExtra(EXTRA_LINK_ID),
                actions = intent.getStringArrayExtra(EXTRA_ACTIONS)?.toList().orEmpty(),
                occurrenceKey = intent.getStringExtra(EXTRA_OCCURRENCE),
            )

        private const val EXTRA_ID = "reminder_id"
        private const val EXTRA_TITLE = "reminder_title"
        private const val EXTRA_BODY = "reminder_body"
        private const val EXTRA_LINK_KIND = "reminder_link_kind"
        private const val EXTRA_LINK_ID = "reminder_link_id"
        private const val EXTRA_ACTIONS = "reminder_actions"
        private const val EXTRA_OCCURRENCE = "reminder_occurrence"
    }
}
