import { sql, type SQL } from "drizzle-orm";
import { taskState } from "#lib/server/db.ts";

/**
 * Whether the person is one of the people the task is the responsibility of right now (all fixed assignees, or the
 * one whose turn it is in a rotation). The cached verdict, so it reads `task_state` and needs that table in the query.
 */
export function assignedToSql(userId: string): SQL {
  return sql`exists (select 1 from json_each(${taskState.currentAssigneeUserIds}) where json_each.value = ${userId})`;
}
