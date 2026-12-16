import type { z } from "zod";
import type { endpoints } from "#lib/api/registry.ts";
import type { costEntrySchema } from "#lib/api/schemas/costs.ts";
import { toIso } from "#lib/api/schemas/common.ts";
import { costBalances } from "#lib/server/costs/balances.ts";
import { getCostBookRow } from "#lib/server/costs/books.ts";
import {
  deleteCost,
  getCost,
  listCosts,
  recordCost,
  reviewCost,
  updateCost,
  type CostRecord,
} from "#lib/server/costs/costs.ts";
import { costsCsv } from "#lib/server/costs/csv.ts";
import { withNoteHtml } from "#lib/server/docs/note-html.ts";
import { latestExchangeRates } from "#lib/server/costs/exchange-rates.ts";
import { CostImportError } from "#lib/server/costs/import/errors.ts";
import { importCosts } from "#lib/server/costs/import/import.ts";
import { costImportOptionsSchema } from "#lib/api/schemas/cost-import.ts";
import { COST_IMPORT_MAX_FILE_BYTES } from "#lib/api/schemas/cost-import-limits.ts";
import { rateLimitedError } from "#lib/server/api/errors.ts";
import { costImportLimiter } from "#lib/server/auth/rate-limit.ts";
import { moveCostsToBook } from "#lib/server/costs/move.ts";
import { recentCategories } from "#lib/server/costs/recent-categories.ts";
import { costsSummary } from "#lib/server/costs/summary.ts";
import { invalidField } from "#lib/server/service.ts";
import { reply, type Handler } from "../bind";

const yearOf = (today: string) => Number(today.slice(0, 4));

export function wireCost(
  c: CostRecord,
  viewerId: string,
): z.input<typeof costEntrySchema> {
  return {
    id: c.id,
    bookId: c.bookId,
    bookName: c.bookName,
    bookTaxRelevant: c.bookTaxRelevant,
    date: c.date,
    title: c.title,
    amountMinor: c.amountMinor,
    currency: c.currency,
    category: c.category,
    assetId: c.assetId,
    assetName: c.assetName,
    roomId: c.roomId,
    roomName: c.roomName,
    defectId: c.defectId,
    defectNumber: c.defectNumber,
    defectTitle: c.defectTitle,
    serviceLogId: c.serviceLogId,
    serviceLogTitle: c.serviceLogTitle,
    payee: c.payee,
    notes: c.notes,
    paidByUserId: c.paidByUserId,
    paidByName: c.paidByName,
    paidByParticipantId:
      c.payers.length === 1 && c.payers[0]?.outside ? c.payers[0].userId : null,
    payers: c.payers.map((p) => ({
      userId: p.outside ? null : p.userId,
      participantId: p.outside ? p.userId : null,
      name: p.userName,
      outside: p.outside,
      amountMinor: p.amountMinor,
      convertedAmountMinor: p.convertedMinor,
    })),
    splitMode: c.splitMode,
    customSplitBy: c.customSplitBy,
    // The old field lists the household's members only; `bearers` everybody.
    shares: c.shares
      .filter((s) => !s.outside)
      .map((s) => ({
        userId: s.userId,
        userName: s.userName,
        shareBps: s.shareBps,
        amountMinor: s.amountMinor,
      })),
    bearers: c.shares.map((s) => ({
      userId: s.outside ? null : s.userId,
      participantId: s.outside ? s.userId : null,
      name: s.userName,
      outside: s.outside,
      shareBps: s.shareBps,
      amountMinor: s.amountMinor,
      convertedAmountMinor: s.convertedMinor,
    })),
    exchangeRate: c.exchangeRate,
    convertedAmountMinor: c.baseAmountMinor,
    convertedCurrency: c.baseCurrency,
    tags: c.tags,
    countsAsExpense: c.countsAsExpense,
    deductible: c.deductible,
    source: c.source,
    // The address of the item in the person's own finance app is theirs alone.
    providerUrl: c.createdBy === viewerId ? c.providerUrl : null,
    fuelLogId: c.fuelLogId,
    financeLinked: c.providerRef !== null,
    reviewNeeded: c.reviewNeeded,
    reviewedAt: c.reviewedAt ? toIso(c.reviewedAt) : null,
    reviewedByUserId: c.reviewedByUserId,
    receiptTaskId: c.aiTaskId,
    recurrenceId: c.recurrenceId,
    commentCount: c.commentCount,
    createdBy: c.createdBy,
    createdAt: toIso(c.createdAt),
    updatedAt: toIso(c.updatedAt),
  };
}

const detailOf = (c: CostRecord, viewerId: string) =>
  withNoteHtml(wireCost(c, viewerId), { notesHtml: c.notes });

export const list: Handler<typeof endpoints.costsList> = ({ ctx, query }) => {
  const { cursor, limit, ...filter } = query;
  const page = listCosts(ctx, filter, { cursor, limit }, ctx.user.id);
  return {
    items: page.items.map((c) => wireCost(c, ctx.user.id)),
    nextCursor: page.nextCursor,
  };
};

export const create: Handler<typeof endpoints.costsCreate> = async ({
  ctx,
  body,
}) => {
  const { cost, replayed } = recordCost(ctx, body, ctx.user.id);
  const out = await detailOf(cost, ctx.user.id);
  return replayed ? reply(200, out) : out;
};

export const get: Handler<typeof endpoints.costsGet> = ({ ctx, params }) =>
  detailOf(getCost(ctx, params.id), ctx.user.id);

export const update: Handler<typeof endpoints.costsUpdate> = ({
  ctx,
  params,
  body,
}) =>
  detailOf(
    updateCost(ctx, params.id, body, { userId: ctx.user.id }),
    ctx.user.id,
  );

export const remove: Handler<typeof endpoints.costsDelete> = ({
  ctx,
  params,
}) => {
  deleteCost(ctx, params.id);
  return null;
};

export const review: Handler<typeof endpoints.costsReview> = ({
  ctx,
  params,
}) => detailOf(reviewCost(ctx, params.id, ctx.user.id), ctx.user.id);

export const moveToBook: Handler<typeof endpoints.costsMoveToBook> = ({
  ctx,
  body,
}) => moveCostsToBook(ctx, body);

export const importSheet: Handler<typeof endpoints.costsImport> = async ({
  ctx,
  body,
}) => {
  const hit = costImportLimiter.hit(ctx.user.id);
  if (!hit.allowed) throw rateLimitedError(hit.retryAfterMs);
  if (body.file.size > COST_IMPORT_MAX_FILE_BYTES) {
    throw new CostImportError("too_large", { limit: "file" });
  }
  const bytes = new Uint8Array(await body.file.arrayBuffer());
  return importCosts(
    ctx,
    {
      bytes,
      options: body.options ?? costImportOptionsSchema.parse({}),
      today: ctx.today,
    },
    ctx.user,
  );
};

export const summary: Handler<typeof endpoints.costsSummary> = ({
  ctx,
  query,
}) =>
  costsSummary(ctx, query.year ?? yearOf(ctx.today), {
    assetId: query.assetId,
    bookId: query.bookId,
    tagId: query.tagId,
  });

export const recentCategoryCounts: Handler<
  typeof endpoints.costsRecentCategories
> = ({ ctx, query }) => recentCategories(ctx, query);

export const balances: Handler<typeof endpoints.costsBalances> = ({
  ctx,
  query,
}) => {
  if (query.bookId && query.all === true) {
    throw invalidField("all", "Give a book or all=true, not both", "query");
  }
  if (!query.bookId && query.all === false) {
    throw invalidField("bookId", "A book is needed when all=false", "query");
  }
  return costBalances(ctx, { bookId: query.bookId }, ctx.user);
};

export const exportCsv: Handler<typeof endpoints.costsExport> = ({
  ctx,
  query,
}) => {
  const year = query.year ?? yearOf(ctx.today);
  const book = query.bookId ? getCostBookRow(ctx, query.bookId) : undefined;
  const name = book
    ? `hauswart-costs-${year}-${book.slug}`
    : `hauswart-costs-${year}`;
  return new Response(
    costsCsv(ctx, year, { bookId: query.bookId, tagId: query.tagId }),
    {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${name}.csv"`,
      },
    },
  );
};

export const exchangeRates: Handler<typeof endpoints.costsExchangeRates> = ({
  ctx,
}) => latestExchangeRates(ctx);
