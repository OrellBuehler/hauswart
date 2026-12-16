/**
 * Who a task is the responsibility of, read from what the API sends. A server from before several people could share
 * a task sends one `assigneeUserId` and no list, so the list is optional on the wire and these helpers fall back to
 * the one person.
 */

export interface Assignee {
  id: string;
  name: string | null;
}

/** The fixed assignees of a task: the list, else the single assignee, else nobody. */
export function assigneeIdsOf(task: {
  assigneeUserId: string | null;
  assigneeUserIds?: readonly string[] | undefined;
}): string[] {
  return (
    task.assigneeUserIds?.slice() ??
    (task.assigneeUserId ? [task.assigneeUserId] : [])
  );
}

/** Everyone the task is the responsibility of now: all fixed assignees, or the one whose turn it is in a rotation. */
export function currentAssigneeIdsOf(
  state:
    | {
        currentAssigneeUserId: string | null;
        currentAssigneeUserIds?: readonly string[] | undefined;
      }
    | null
    | undefined,
): string[] {
  if (!state) return [];
  return (
    state.currentAssigneeUserIds?.slice() ??
    (state.currentAssigneeUserId ? [state.currentAssigneeUserId] : [])
  );
}

export function assigneesFromIds(
  ids: readonly string[],
  people: ReadonlyMap<string, string>,
): Assignee[] {
  return ids.map((id) => ({ id, name: people.get(id) ?? null }));
}

/** The assignees of a dashboard entry, which carries the names with the ids. */
export function assigneesOfDashboardTask(task: {
  assigneeUserId: string | null;
  assigneeName: string | null;
  assigneeUserIds?: readonly string[] | undefined;
  assigneeNames?: readonly string[] | undefined;
}): Assignee[] {
  const ids = assigneeIdsOf({
    assigneeUserId: task.assigneeUserId,
    assigneeUserIds: task.assigneeUserIds,
  });
  // The names are those of the ids that are known people, in order: only a full set can be paired up.
  const names =
    task.assigneeNames?.length === ids.length ? task.assigneeNames : undefined;
  return ids.map((id, index) => ({
    id,
    name: names
      ? (names[index] ?? null)
      : index === 0
        ? task.assigneeName
        : null,
  }));
}
