import { z } from "zod";
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_AREAS,
  ACTIVITY_ENTITY_TYPES,
  ACTIVITY_SOURCES,
  ACTIVITY_VALUE_TYPES,
} from "../enums";
import {
  idSchema,
  inputDateSchema,
  isoTimestampSchema,
  paginated,
  paginationQuerySchema,
} from "./common";

export const activityValueSchema = z
  .object({
    value: z.string(),
    label: z
      .string()
      .nullable()
      .describe(
        "The name of what the value stands for, as it was then: of the record a `reference` points at, of the person a share or a payment belongs to.",
      ),
    currency: z.string().nullable(),
  })
  .meta({ id: "ActivityValue" });
export type ActivityValue = z.infer<typeof activityValueSchema>;

export const activityChangeSchema = z
  .object({
    field: z
      .string()
      .describe("The field as the API names it, e.g. `amountMinor`."),
    type: z.enum(ACTIVITY_VALUE_TYPES),
    before: z
      .array(activityValueSchema)
      .describe(
        "What the field held. Empty: nothing. Of a list (tags, shares) only the entries that are gone or changed.",
      ),
    after: z.array(activityValueSchema),
    cut: z
      .boolean()
      .describe(
        "A long text was shortened to the part around the change; `GET /activity/{id}` has it whole.",
      ),
  })
  .meta({ id: "ActivityChange" });
export type ActivityChange = z.infer<typeof activityChangeSchema>;

export const activityEntrySchema = z
  .object({
    id: z.string(),
    batchId: z
      .string()
      .describe(
        "Entries with the same `batchId` were one action, e.g. a deleted device and everything that went with it.",
      ),
    at: isoTimestampSchema,
    actor: z
      .object({ id: z.string(), displayName: z.string() })
      .nullable()
      .describe("Null when nobody did it: see `source`."),
    source: z.enum(ACTIVITY_SOURCES),
    tokenName: z
      .string()
      .nullable()
      .describe(
        "The name of the API token or device, for the person it belongs to; null for everybody else.",
      ),
    action: z.enum(ACTIVITY_ACTIONS),
    entityType: z.enum(ACTIVITY_ENTITY_TYPES),
    entityId: z.string(),
    title: z
      .string()
      .nullable()
      .describe("Its name at the time; null for what has none."),
    parent: z
      .object({
        entityType: z.enum(ACTIVITY_ENTITY_TYPES),
        entityId: z.string(),
        title: z.string().nullable(),
      })
      .nullable()
      .describe(
        "What it belongs to: the device of a note, the task of a completion.",
      ),
    changes: z.array(activityChangeSchema),
    url: z
      .string()
      .nullable()
      .describe("The page of the web app that shows it; null once it is gone."),
    related: z
      .number()
      .int()
      .min(0)
      .describe("How many other entries the same action has (`?batchId=`)."),
    onlyYou: z
      .boolean()
      .describe(
        "The entry is about something of the caller's own; nobody else sees it.",
      ),
  })
  .meta({ id: "ActivityEntry" });
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export const listActivityQuerySchema = paginationQuerySchema.extend({
  batchId: idSchema
    .optional()
    .describe("Every entry of one action, in the order it happened."),
  area: z.enum(ACTIVITY_AREAS).optional(),
  entityType: z.enum(ACTIVITY_ENTITY_TYPES).optional(),
  entityId: idSchema
    .optional()
    .describe(
      "The history of one record: its own entries and those of what belongs to it (with `entityType`).",
    ),
  actorId: idSchema.optional(),
  source: z.enum(ACTIVITY_SOURCES).optional(),
  action: z.enum(ACTIVITY_ACTIONS).optional(),
  from: inputDateSchema.optional(),
  to: inputDateSchema.optional().describe("The last day, included."),
  q: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Part of the name of the record or of what it belongs to."),
});
export type ListActivityQuery = z.output<typeof listActivityQuerySchema>;

export const listActivityResponseSchema = paginated(activityEntrySchema);
