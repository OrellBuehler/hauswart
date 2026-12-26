import { ne } from "drizzle-orm";
import { users } from "#lib/server/db.ts";
import { notifyPerson } from "#lib/server/notifications/deliveries.ts";
import type { ServiceContext } from "#lib/server/service.ts";

/**
 * Tells everybody in the household but the person who reported it about a new defect. The defect is stored by now, so a
 * failure here is logged and nothing else.
 */
export async function notifyNewDefect(
  ctx: ServiceContext,
  defect: { id: string; title: string },
  reporter: { id: string; username: string; displayName: string | null },
): Promise<void> {
  try {
    const others = ctx.db
      .select({ id: users.id, locale: users.locale })
      .from(users)
      .where(ne(users.id, reporter.id))
      .all();
    for (const person of others) {
      await notifyPerson(
        ctx,
        {
          kind: "defect",
          taskId: null,
          dedupeKey: `defect:${defect.id}:${person.id}`,
          titleKey: "notification_defect",
          params: {
            author: reporter.displayName ?? reporter.username,
            title: defect.title,
          },
          url: `/defects/${defect.id}`,
        },
        person,
      );
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "defects.notification_failed",
        name: err instanceof Error ? err.name : "NonError",
      }),
    );
  }
}
