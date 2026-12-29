package ch.orellbuehler.hauswart.feature.activity

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.ActivityChange
import ch.orellbuehler.hauswart.api.generated.ActivityEntry
import ch.orellbuehler.hauswart.api.generated.ActivityValue
import ch.orellbuehler.hauswart.api.generated.Trigger
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.formatNumber
import ch.orellbuehler.hauswart.feature.tasks.ChoiceOption
import ch.orellbuehler.hauswart.feature.tasks.describeTrigger
import ch.orellbuehler.hauswart.i18n.ACTIVITY_CHOICES
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.SerializationException

/** A text longer than this stands in a block of its own instead of in the line. */
private const val LONG_TEXT = 80

/** One field of an entry in words: what it held and what it holds now, each empty for nothing. */
data class ActivityChangeView(
    /** "Telefon" */
    val field: String,
    val before: String,
    val after: String,
    /** The values are not kept (a secret): [after] only says that it changed. */
    val hidden: Boolean,
    /** Notes and pages: shown as blocks below each other. */
    val block: Boolean,
    /** The whole change as a sentence for a screen reader. */
    val spoken: String,
)

/** A message by a name put together from what the server sent; a newer server may send what this app has no word for. */
private fun named(
    key: String,
    otherwise: String,
): String = tr(if (I18n.has(key)) key else otherwise)

/** `roomId` of the API is `activity_field_room_id` in the messages. */
internal fun activityFieldLabel(field: String): String =
    named("activity_field_" + field.replace(Regex("[A-Z]")) { "_" + it.value.lowercase() }, "activity_field_other")

private fun typeLabel(entityType: String): String = named("activity_type_$entityType", "activity_type_other")

private fun choiceText(
    entityType: String,
    field: String,
    value: String,
): String {
    val prefix = ACTIVITY_CHOICES["$entityType.$field"] ?: return value
    return named("${prefix}_${value.lowercase()}", "activity_type_other")
}

private fun scheduleText(json: String): String =
    try {
        describeTrigger(ApiHttp.JSON.decodeFromString(Trigger.serializer(), json))
    } catch (_: SerializationException) {
        // The schedule of a newer server: that it changed is still true.
        tr("activity_value_changed")
    }

/** One value of a change, in words. */
internal fun activityValueText(
    entityType: String,
    change: ActivityChange,
    item: ActivityValue,
    timeZone: String,
): String {
    val value = item.value

    fun of(text: String) = item.label?.let { "$it: $text" } ?: text
    return when (change.type) {
        "reference" -> item.label ?: tr("activity_value_gone")
        "money" -> of(value.toLongOrNull()?.let { Money.format(it, item.currency ?: "CHF") } ?: value)
        "share" -> of(value.toDoubleOrNull()?.let { formatNumber(it / 100) + " %" } ?: value)
        "choice" -> of(choiceText(entityType, change.field, value))
        "number" -> of(value.toDoubleOrNull()?.let(::formatNumber) ?: value)
        "boolean" -> tr(if (value == "true") "common_yes" else "common_no")
        "date" -> Dates.format(value)
        "instant" -> Dates.dateTime(value, timeZone)
        "json" -> scheduleText(value)
        else -> value
    }
}

internal fun activityChangeView(
    entityType: String,
    change: ActivityChange,
    timeZone: String,
): ActivityChangeView {
    val field = activityFieldLabel(change.field)
    if (change.type == "changed") {
        val changed = tr("activity_value_changed")
        return ActivityChangeView(field, "", changed, hidden = true, block = false, spoken = "$field: $changed")
    }

    fun side(values: List<ActivityValue>) = values.joinToString(", ") { activityValueText(entityType, change, it, timeZone) }
    val before = side(change.before)
    val after = side(change.after)
    val spoken =
        when {
            before.isEmpty() -> after
            after.isEmpty() -> "${tr("activity_before")}: $before"
            else -> "${tr("activity_before")}: $before, ${tr("activity_after")}: $after"
        }
    return ActivityChangeView(
        field = field,
        before = before,
        after = after,
        hidden = false,
        block = change.type == "text" && (change.before + change.after).any { it.value.length > LONG_TEXT || '\n' in it.value },
        spoken = "$field: $spoken",
    )
}

/** "Gerät geändert", "Aufgabe erledigt". */
internal fun activityWhat(entry: ActivityEntry): String {
    if (entry.action == "created") {
        if (entry.entityType == "part_movement") return tr("activity_did_stock")
        if (entry.entityType == "task_completion") {
            val kind =
                entry.changes
                    .firstOrNull { it.field == "kind" }
                    ?.after
                    ?.firstOrNull()
                    ?.value
            return tr(if (kind == "skipped") "activity_did_skipped" else "activity_did_completed")
        }
    }
    val what = typeLabel(entry.entityType)
    return if (entry.action in ActivityEntry.ACTION_VALUES) tr("activity_did_${entry.action}", "what" to what) else what
}

/** Who did it and, unless it was in the browser, by which way: "Anna · Assistent «Laptop»". */
internal fun activityWho(entry: ActivityEntry): String {
    val who = entry.actor?.displayName ?: tr(if (entry.source == "automation") "activity_by_nobody" else "activity_by_unknown")
    if (entry.source == "web" || entry.source !in ActivityEntry.SOURCE_VALUES) return who
    val source = tr("activity_source_${entry.source}")
    val name = entry.tokenName ?: return "$who · $source"
    return "$who · " + tr("activity_source_named", "source" to source, "name" to name)
}

/** The parts of the household the log can be filtered by, each with the title of its section. */
private val AREAS =
    listOf(
        "tasks" to "nav_tasks",
        "appointments" to "nav_appointments",
        "assets" to "nav_inventory",
        "vehicles" to "nav_garage",
        "rooms" to "nav_rooms",
        "docs" to "nav_docs",
        "defects" to "nav_defects",
        "parts" to "nav_parts",
        "contacts" to "nav_contacts",
        "costs" to "nav_costs",
        "insurance" to "nav_insurance",
        "household" to "activity_type_household",
    )

private fun all() = ChoiceOption("", tr("activity_filter_all"))

fun activityAreaOptions(): List<ChoiceOption> = listOf(all()) + AREAS.map { (value, key) -> ChoiceOption(value, tr(key)) }

fun activityActionOptions(): List<ChoiceOption> =
    listOf(all()) + ActivityEntry.ACTION_VALUES.map { ChoiceOption(it, tr("activity_action_$it")) }

fun activitySourceOptions(): List<ChoiceOption> =
    listOf(all()) + ActivityEntry.SOURCE_VALUES.map { ChoiceOption(it, tr("activity_source_$it")) }
