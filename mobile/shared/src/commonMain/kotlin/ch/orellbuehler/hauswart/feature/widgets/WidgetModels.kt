package ch.orellbuehler.hauswart.feature.widgets

import kotlinx.serialization.Serializable

/** The version of the file the widgets read; a widget of another version of the app shows nothing until the app wrote it again. */
internal const val WIDGET_VERSION = 1

/**
 * What the widgets of the Home and Lock Screen show, worded and ready to draw: the app writes it, and the widget only picks the
 * moment that is now. A widget has little memory and no time to ask a server, so it neither has the shared module nor the session.
 */
@Serializable
internal data class WidgetSnapshot(
    val version: Int,
    val signedIn: Boolean,
    val labels: WidgetLabels,
    /** Null while there is nothing to settle, or nobody is signed in. */
    val balance: WidgetBalance?,
    /** In the order of [WidgetMoment.from]; empty while nobody is signed in. */
    val moments: List<WidgetMoment>,
)

/** What changes with time alone: the tasks on every new day, the appointment also when one starts or ends. */
@Serializable
internal data class WidgetMoment(
    /** Milliseconds since the epoch; the moment holds until the next one. */
    val from: Long,
    /** Due on this day or before, the oldest first, at most [WIDGET_TASKS]. */
    val tasks: List<WidgetTask>,
    val taskCount: Int,
    /** "3 Aufgaben sind fällig", or that everything is done. */
    val tasksText: String,
    val appointment: WidgetAppointment?,
    /** The app did not write for days: what it knew no longer says anything about today. */
    val stale: Boolean,
)

@Serializable
internal data class WidgetTask(
    val id: String,
    val title: String,
    /** "vor 2 Tagen · Küche · Anna"; empty without any of it. */
    val detail: String,
    val overdue: Boolean,
    /** The occurrence that the button completes. */
    val occurrenceKey: String?,
    /** False for a task that asks for an odometer reading: it is completed in the app. */
    val checkable: Boolean,
)

@Serializable
internal data class WidgetAppointment(
    val id: String,
    val title: String,
    /** "Heute, 14:00", or "Läuft · bis 15:00". */
    val whenText: String,
    val place: String,
)

@Serializable
internal data class WidgetBalance(
    /** "Du bekommst" or "Du schuldest", above [amount]; the whole message when [amount] is empty. */
    val label: String,
    val amount: String,
    /** Both in one line. */
    val text: String,
    /** `ok`, `overdue` or `muted`. */
    val tone: String,
)

/** The texts around the data, in the language of the app: the widgets cannot read its message files. */
@Serializable
internal data class WidgetLabels(
    val today: String,
    val nextAppointment: String,
    val noAppointment: String,
    val balance: String,
    val noBalance: String,
    val complete: String,
    /** Nobody is signed in. */
    val signIn: String,
    /** See [WidgetMoment.stale]. */
    val stale: String,
)
