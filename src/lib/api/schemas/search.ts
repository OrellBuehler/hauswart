import { z } from "zod";
import { queryBooleanSchema } from "./common";

export const SEARCH_HIT_TYPES = [
  "page",
  "asset",
  "room",
  "task",
  "defect",
  "contact",
  "part",
  "asset_hint",
  "insurance_policy",
  "appointment",
  "cost",
  "recurring_cost",
  "budget",
  "document",
] as const;
export const searchHitTypeSchema = z.enum(SEARCH_HIT_TYPES);

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  /** Restrict to one kind of result. */
  type: searchHitTypeSchema.optional(),
  /** Also find cost entries, recurring costs and budgets. Without it they are only found as the `type` asked for: apps up to 1.3.0 do not know them. */
  costs: queryBooleanSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const searchHitSchema = z
  .object({
    type: searchHitTypeSchema,
    id: z.string(),
    title: z.string(),
    /** Plain text, not HTML-safe: escape it when displaying. Never contains secret text. */
    snippet: z.string(),
    /** App path of the hit: `/docs/<slug>`, `/assets/<id>` (also for plants and for a hint, which opens its asset), `/rooms/<id>`, `/tasks/<id>`, `/defects/<id>`, `/parts/<id>`, `/contacts/<id>`, `/insurance/<id>`, `/appointments/<id>`, `/costs/<id>`, `/costs/recurring/<id>`, `/costs/budgets` (every budget); a document opens the first thing it is linked to (its `id` is `<provider>:<externalId>`). Documents are matched by title only, and only those the caller's own account can read. */
    url: z.string(),
    /** Of a cost entry, a recurring cost and a budget: its amount, and for a cost entry the day it is booked on. */
    cost: z
      .object({
        amountMinor: z.number().int(),
        currency: z.string(),
        date: z.string().nullable(),
      })
      .optional(),
  })
  .meta({ id: "SearchHit" });

export const searchResponseSchema = z.object({
  items: z.array(searchHitSchema),
});
