package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.i18n.tr

/** A preparation as the form edits it; [id] is empty for one that does not exist yet. */
data class PreparationForm(
    val key: String,
    val id: String = "",
    val title: String = "",
    val kind: String = "generic",
    val leadDays: String = "7",
)

/**
 * The task form: every field as typed. Screens read a field with [valueOf] and change it with
 * [withField] so that they never copy this class.
 */
data class TaskForm(
    val title: String = "",
    val description: String = "",
    val category: String = "maintenance",
    val priority: String = "normal",
    val effort: String = "",
    /** What doing it once costs, for the cost forecast. */
    val expectedCost: String = "",
    val assetId: String = "",
    val roomId: String = "",
    val trigger: TriggerForm = TriggerForm(),
    val assignMode: String = "none",
    /** The people who share a fixed task (jointly responsible); the first one is the first assignee. */
    val assigneeUserIds: List<String> = emptyList(),
    val rotationOrder: List<String> = emptyList(),
    val rotationStrategy: String = "alternate",
    val notifyMode: String = "assignee",
    val graceDays: String = "0",
    val dueSoonDays: String = "",
    val preparations: List<PreparationForm> = emptyList(),
) {
    fun valueOf(field: String): String =
        when (field) {
            "title" -> title
            "description" -> description
            "category" -> category
            "priority" -> priority
            "effort" -> effort
            "expectedCost" -> expectedCost
            "assetId" -> assetId
            "roomId" -> roomId
            "assignMode" -> assignMode
            "rotationStrategy" -> rotationStrategy
            "notifyMode" -> notifyMode
            "graceDays" -> graceDays
            "dueSoonDays" -> dueSoonDays
            else -> ""
        }

    fun withField(
        field: String,
        text: String,
    ): TaskForm =
        when (field) {
            "title" -> copy(title = text)
            "description" -> copy(description = text)
            "category" -> copy(category = text)
            "priority" -> copy(priority = text)
            "effort" -> copy(effort = text)
            "expectedCost" -> copy(expectedCost = text)
            "assetId" -> copy(assetId = text)
            "roomId" -> copy(roomId = text)
            "assignMode" -> copy(assignMode = text)
            "rotationStrategy" -> copy(rotationStrategy = text)
            "notifyMode" -> copy(notifyMode = text)
            "graceDays" -> copy(graceDays = text)
            "dueSoonDays" -> copy(dueSoonDays = text)
            else -> this
        }

    fun withTrigger(next: TriggerForm): TaskForm = copy(trigger = next)

    /**
     * How many of the fields in "Weitere Angaben" hold something other than their default: Beschreibung, Kategorie, Priorität,
     * Aufwand, erwartete Kosten, Raum, the rest of the rhythm, Erinnerungen an, Karenzfrist, Bald fällig ab and the preparations (one for the list).
     */
    fun moreFilled(today: String): Int =
        countFilled(
            description.isNotBlank(),
            category != "maintenance",
            priority != "normal",
            effort.isNotBlank(),
            expectedCost.isNotBlank(),
            roomId.isNotEmpty(),
            notifyMode != "assignee",
            graceDays.isNotBlank() && graceDays.trim() != "0",
            dueSoonDays.isNotBlank(),
            preparations.isNotEmpty(),
        ) + trigger.moreFilled(today)

    /**
     * The defaults inside the section that change what the task does, one short line: when the first date is (a new task is due
     * on it) and, for a task nobody is responsible for, who is reminded.
     */
    fun moreSummary(today: String): String =
        listOf(
            trigger.startSummary(today),
            if (assignMode == "none" && notifyMode == "assignee") tr("task_more_summary_notify_all") else "",
        ).filter { it.isNotEmpty() }.joinToString(" · ")

    /** Adds the person to a fixed task or takes them off again; who is ticked first stays the first assignee. */
    fun toggleAssignee(userId: String): TaskForm =
        copy(assigneeUserIds = if (userId in assigneeUserIds) assigneeUserIds - userId else assigneeUserIds + userId)

    fun addRotation(userId: String): TaskForm =
        if (userId.isEmpty() ||
            userId in rotationOrder
        ) {
            this
        } else {
            copy(rotationOrder = rotationOrder + userId)
        }

    fun removeRotation(index: Int): TaskForm = copy(rotationOrder = rotationOrder.filterIndexed { i, _ -> i != index })

    fun moveRotation(
        index: Int,
        delta: Int,
    ): TaskForm {
        val target = index + delta
        if (index !in rotationOrder.indices || target !in rotationOrder.indices) return this
        val next = rotationOrder.toMutableList()
        next[index] = rotationOrder[target]
        next[target] = rotationOrder[index]
        return copy(rotationOrder = next)
    }

    fun addPreparation(key: String): TaskForm = copy(preparations = preparations + PreparationForm(key = key))

    fun removePreparation(key: String): TaskForm = copy(preparations = preparations.filter { it.key != key })

    fun withPreparation(
        key: String,
        field: String,
        text: String,
    ): TaskForm =
        copy(
            preparations =
                preparations.map { p ->
                    if (p.key != key) {
                        p
                    } else {
                        when (field) {
                            "title" -> p.copy(title = text)
                            "kind" -> p.copy(kind = text)
                            "leadDays" -> p.copy(leadDays = text)
                            else -> p
                        }
                    }
                },
        )
}
