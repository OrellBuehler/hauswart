import type { z } from "zod";
import type { IntegrationKind } from "#lib/api/enums.ts";
import type { createAppointmentRequestSchema } from "#lib/api/schemas/appointments.ts";
import type { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import type { createContactRequestSchema } from "#lib/api/schemas/contacts.ts";
import type { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import type {
  createPageRequestSchema,
  updatePageRequestSchema,
} from "#lib/api/schemas/docs.ts";
import type { createHintRequestSchema } from "#lib/api/schemas/hints.ts";
import type { updateHouseholdRequestSchema } from "#lib/api/schemas/household.ts";
import type { createTaskRequestSchema } from "#lib/api/schemas/tasks.ts";
import { callCore } from "./go-server.ts";

/**
 * What a test sets up beside the API: functions of the server under test, called without a request
 * (`cmd/testserver/core.go` lists them).
 */
export interface CoreContext {
  /** The instant to work as of; the clock of the test without one. */
  now?: number;
  /** The id of the person who does it. */
  as?: string;
}

interface Entity {
  id: string;
}

const core =
  <Args extends unknown[], Result = Entity>(name: string) =>
  (ctx: CoreContext, ...args: Args): Promise<Result> =>
    callCore(name, ctx, args) as Promise<Result>;

type Output<S extends z.ZodType> = z.output<S>;

export const createAppointment =
  core<[Output<typeof createAppointmentRequestSchema>]>("createAppointment");
export const createAsset =
  core<[Output<typeof createAssetRequestSchema>]>("createAsset");
export const createContact =
  core<[Output<typeof createContactRequestSchema>]>("createContact");
export const createHint =
  core<[assetId: string, Output<typeof createHintRequestSchema>]>("createHint");
export const createPage = core<
  [Output<typeof createPageRequestSchema>],
  Entity & { slug: string; rev: number }
>("createPage");
export const updatePage =
  core<[slug: string, Output<typeof updatePageRequestSchema>]>("updatePage");
export const createRoom = core<[{ name: string }]>("createRoom");
export const createTask =
  core<[Output<typeof createTaskRequestSchema>, createdBy: string | null]>(
    "createTask",
  );
export const updateHousehold = core<
  [Output<typeof updateHouseholdRequestSchema>],
  unknown
>("updateHousehold");
/** `HAUSWART_TWO_FACTOR_RESET`, as at a start of the server. */
export const resetTwoFactorOf = core<[username: string], null>(
  "resetTwoFactorOf",
);
/** Brings the task states up to date and writes the notifications that follow. */
export const sweepTasks = core<[], null>("sweepTasks");

export const createCost = core<
  [
    Output<typeof createCostRequestSchema> & {
      createdBy: string;
      origin?: {
        source: string;
        connectionId: string;
        ref: string;
        url: string | null;
      };
    },
  ]
>("createCost");

const attach = core<[Record<string, unknown>], Entity & { size: number }>(
  "createAttachment",
);
export const createAttachment = (
  ctx: CoreContext,
  {
    bytes,
    ...file
  }: {
    bytes: Uint8Array;
    filename: string;
    ownerType: string;
    ownerId: string;
    guestVisible?: boolean;
    uploadedBy?: string | null;
  },
) => attach(ctx, { ...file, bytes: Buffer.from(bytes).toString("base64") });

export const saveConnection = core<
  [
    kind: IntegrationKind,
    userId: string | null,
    {
      baseUrl: string;
      token: string;
      allowInsecureTls: boolean;
      config?: Record<string, unknown>;
      enabled?: boolean;
    },
  ],
  Entity & { baseUrl: string }
>("saveConnection");

/** Reads every connected person's documents into the cache, also those of a connection that is backing off. */
export const syncDocuments = core<[ignoreBackoff?: boolean], null>(
  "syncDocuments",
);
export const resumeUploads = core<[], null>("resumeUploads");
export const pruneFinishedUploads = core<[], number>("pruneFinishedUploads");

export const recordSuggestion = core<
  [
    {
      connectionId: string;
      userId: string;
      kind: string;
      providerRef: string;
      payload: Record<string, unknown>;
      billRefs?: string[];
      status?: string;
    },
  ],
  Entity & { kind: string; payload: Record<string, unknown> }
>("recordSuggestion");

export const upsertFinanceBillTask = core<
  [
    {
      connectionId: string;
      kind: string;
      ownerId: string;
      billId: string;
      title: string;
      dueDate: string;
      status: string;
      amountMinor: number | null;
      currency: string;
      url: string | null;
    },
  ],
  { taskId: string | null }
>("upsertFinanceBillTask");
