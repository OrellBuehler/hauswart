package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.api.generated.TaskState

/**
 * Who a task is the responsibility of. A fixed task can be shared by several people who are jointly responsible; a server
 * from before that sends no list, only the first person, so [list] is optional and [single] stands in for it.
 */
fun assigneeIdsOf(
    single: String?,
    list: List<String>?,
): List<String> = list ?: listOfNotNull(single)

/** Everyone the task is the responsibility of now: all fixed assignees, or the one whose turn it is in a rotation. */
fun currentAssigneeIdsOf(state: TaskState?): List<String> =
    state?.let { assigneeIdsOf(it.currentAssigneeUserId, it.currentAssigneeUserIds) }.orEmpty()

/** The people as one line ("Anna, Ben"), null for nobody. */
fun assigneeLine(names: List<String>): String? = names.takeIf { it.isNotEmpty() }?.joinToString(", ")
