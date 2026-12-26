import type { endpoints } from "#lib/api/registry.ts";
import {
  addEvent,
  changeStatus,
  createDefect,
  deleteDefect,
  getDefectDetail,
  getTimeline,
  listDefects,
  updateDefect,
} from "#lib/server/defects/defects.ts";
import { notifyNewDefect } from "#lib/server/defects/notify.ts";
import { exportDefectsPdf } from "#lib/server/defects/pdf.ts";
import { inTurn, withNoteHtml } from "#lib/server/docs/note-html.ts";
import type { Handler } from "../bind";
import {
  wireDefect,
  wireDefectDetail,
  wireDefectEvent,
  wireTimelineItem,
} from "../wire";

const textsOf = (d: { descriptionMd: string; resolutionMd: string }) => ({
  descriptionHtml: d.descriptionMd,
  resolutionHtml: d.resolutionMd,
});

const withHtml = (d: Parameters<typeof wireDefect>[0]) =>
  withNoteHtml(wireDefect(d), textsOf(d));

const detailOf = (d: Parameters<typeof wireDefectDetail>[0]) =>
  withNoteHtml(wireDefectDetail(d), textsOf(d));

export const list: Handler<typeof endpoints.defectsList> = ({ ctx, query }) => {
  const { cursor, limit, ...filter } = query;
  const page = listDefects(ctx, filter, { cursor, limit });
  return { items: page.items.map(wireDefect), nextCursor: page.nextCursor };
};

export const create: Handler<typeof endpoints.defectsCreate> = async ({
  ctx,
  body,
}) => {
  const defect = await createDefect(ctx, body, ctx.user.id);
  await notifyNewDefect(ctx, defect, ctx.user);
  return withHtml(defect);
};

export const get: Handler<typeof endpoints.defectsGet> = ({ ctx, params }) =>
  detailOf(getDefectDetail(ctx, params.id));

export const update: Handler<typeof endpoints.defectsUpdate> = async ({
  ctx,
  params,
  body,
}) => withHtml(await updateDefect(ctx, params.id, body));

export const remove: Handler<typeof endpoints.defectsDelete> = ({
  ctx,
  params,
}) => {
  deleteDefect(ctx, params.id);
  return null;
};

export const status: Handler<typeof endpoints.defectsStatus> = async ({
  ctx,
  params,
  body,
}) => detailOf(await changeStatus(ctx, params.id, body, ctx.user.id));

export const addCorrespondence: Handler<typeof endpoints.defectsAddEvent> = ({
  ctx,
  params,
  body,
}) => wireDefectEvent(addEvent(ctx, params.id, body, ctx.user.id));

export const timeline: Handler<typeof endpoints.defectsTimeline> = async ({
  ctx,
  params,
}) => ({
  items: await inTurn(
    await getTimeline(ctx, { id: ctx.user.id, role: ctx.user.role }, params.id),
    async (item) =>
      item.kind === "event"
        ? withNoteHtml(wireTimelineItem(item), { bodyHtml: item.bodyMd })
        : wireTimelineItem(item),
  ),
});

export const exportPdf: Handler<typeof endpoints.defectsExport> = async ({
  ctx,
  query,
}) => {
  const bytes = await exportDefectsPdf(ctx, {
    filter: query,
    locale: ctx.user.locale,
  });
  return new Response(bytes, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="defects-${ctx.today}.pdf"`,
    },
  });
};
