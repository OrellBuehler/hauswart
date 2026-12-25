import type { endpoints } from "#lib/api/registry.ts";
import {
  listNotifications,
  markAllRead,
  markRead,
  type NotificationRow,
  unreadCount,
} from "#lib/server/notifications/notifications.ts";
import { withTextForApps } from "#lib/server/notifications/text.ts";
import type { Handler } from "../bind";
import type { AuthedContext } from "../context";
import { wireNotification } from "../wire";

/** The released mobile apps show a message key they do not know as it is, so they get the text of these kinds instead. */
function forCaller(ctx: AuthedContext, row: NotificationRow) {
  const { principal } = ctx;
  const app = principal.auth === "token" && principal.token.kind === "mobile";
  return wireNotification(app ? withTextForApps(row, ctx.user.locale) : row);
}

export const list: Handler<typeof endpoints.notificationsList> = ({
  ctx,
  query,
}) => {
  const page = listNotifications(
    ctx,
    ctx.user.id,
    { unread: query.unread },
    { cursor: query.cursor, limit: query.limit },
  );
  return {
    items: page.items.map((row) => forCaller(ctx, row)),
    nextCursor: page.nextCursor,
  };
};

export const read: Handler<typeof endpoints.notificationsRead> = ({
  ctx,
  params,
}) => forCaller(ctx, markRead(ctx, ctx.user.id, params.id));

export const readAll: Handler<typeof endpoints.notificationsReadAll> = ({
  ctx,
}) => ({ updated: markAllRead(ctx, ctx.user.id) });

export const count: Handler<typeof endpoints.notificationsUnreadCount> = ({
  ctx,
}) => ({ count: unreadCount(ctx, ctx.user.id) });
