import type { z } from "zod";
import type { endpoints } from "#lib/api/registry.ts";
import type { costBookSchema } from "#lib/api/schemas/cost-books.ts";
import { toIso } from "#lib/api/schemas/common.ts";
import {
  createCostBook,
  deleteCostBook,
  getCostBook,
  listCostBooks,
  setCostBookParticipants,
  updateCostBook,
  type CostBookRecord,
} from "#lib/server/costs/books.ts";
import type { Handler } from "../bind";

export function wireCostBook(
  b: CostBookRecord,
): z.input<typeof costBookSchema> {
  return {
    id: b.id,
    name: b.name,
    slug: b.slug,
    icon: b.icon,
    defaultSplitMode: b.defaultSplitMode,
    taxRelevant: b.taxRelevant,
    archivedAt: b.archivedAt ? toIso(b.archivedAt) : null,
    sortOrder: b.sortOrder,
    isDefault: b.isDefault,
    group: b.group,
    participants: b.participants.map((p) => ({
      id: p.id,
      userId: p.outside ? null : p.id,
      participantId: p.outside ? p.id : null,
      name: p.name,
      outside: p.outside,
      archived: p.archived,
    })),
    entryCount: b.entryCount,
    settlementCount: b.settlementCount,
    createdAt: toIso(b.createdAt),
    updatedAt: toIso(b.updatedAt),
  };
}

export const list: Handler<typeof endpoints.costBooksList> = ({
  ctx,
  query,
}) => {
  const page = listCostBooks(ctx, query, query);
  return { items: page.items.map(wireCostBook), nextCursor: page.nextCursor };
};

export const create: Handler<typeof endpoints.costBooksCreate> = ({
  ctx,
  body,
}) => wireCostBook(createCostBook(ctx, body));

export const get: Handler<typeof endpoints.costBooksGet> = ({ ctx, params }) =>
  wireCostBook(getCostBook(ctx, params.id));

export const update: Handler<typeof endpoints.costBooksUpdate> = ({
  ctx,
  params,
  body,
}) => wireCostBook(updateCostBook(ctx, params.id, body));

export const remove: Handler<typeof endpoints.costBooksDelete> = ({
  ctx,
  params,
}) => {
  deleteCostBook(ctx, params.id);
  return null;
};

export const setParticipants: Handler<
  typeof endpoints.costBooksParticipantsPut
> = ({ ctx, params, body }) =>
  wireCostBook(setCostBookParticipants(ctx, params.id, body));
