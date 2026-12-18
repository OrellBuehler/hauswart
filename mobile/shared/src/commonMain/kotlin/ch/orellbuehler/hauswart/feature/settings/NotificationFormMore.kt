package ch.orellbuehler.hauswart.feature.settings

import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.i18n.tr

/** The fields of the notification settings that sit in the closed section; the switch, the targets and the stages stay outside. */
val NOTIFY_MORE_FIELDS: Set<String> = setOf("manual", "quiet")

/** How many entries of the closed section are set: quiet hours, and a service typed by hand and not yet added. */
fun notifyMoreFilled(
    quietOn: Boolean,
    manualTyped: Boolean,
): Int = countFilled(quietOn, manualTyped)

/** Names the quiet hours in the header of the closed section, as they silence what the other settings switch on. */
fun notifyMoreSummary(
    quietOn: Boolean,
    quietStart: String,
    quietEnd: String,
): String =
    if (quietOn && quietStart.isNotBlank() && quietEnd.isNotBlank()) {
        tr("notify_more_quiet_summary", "start" to quietStart, "end" to quietEnd)
    } else {
        ""
    }
