import { createHash } from "node:crypto";
import {
  eq,
  getTableColumns,
  getTableName,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  SYNC_TOPICS,
  type AttachmentOwnerType,
  type CommentEntityType,
  type SyncTopic,
} from "#lib/api/enums.ts";
import {
  aiTasks,
  appointments,
  assetContacts,
  assetHints,
  assetNotes,
  assetParts,
  assets,
  attachments,
  comments,
  connections,
  contacts,
  costBookParticipants,
  costBooks,
  costBudgets,
  costEntries,
  costEntryPayers,
  costEntryShares,
  costEntryTags,
  costRecurrences,
  costTags,
  defectEvents,
  defects,
  docPageRevisions,
  docPages,
  documentLinks,
  documentUploads,
  externalDocuments,
  financeSuggestions,
  floorPlanAssets,
  floorPlanRooms,
  floorPlans,
  fuelLogs,
  household,
  insurancePolicies,
  insurancePolicyAssets,
  notificationPrefs,
  notificationTargets,
  notifications,
  odometerReadings,
  partMovements,
  parts,
  rooms,
  serviceLog,
  settlements,
  taskCompletions,
  taskParts,
  taskPrepCompletions,
  taskPreparations,
  taskState,
  taskSteps,
  tasks,
  tireSetEvents,
  tireSets,
  users,
  vehicleDetails,
  vehicleModels,
} from "#lib/server/db.ts";
import type { ServiceContext } from "#lib/server/service.ts";

/**
 * A table, or the part of one that a topic shows: `where` narrows it (a kind of comment, what belongs to the caller). Its
 * `id` names the combination, so a table that several topics read the same way is counted once per request.
 */
export interface SyncSource {
  id: string;
  table: SQLiteTable;
  where?: (userId: string) => SQL;
  /** Sources of what belongs to one person: a token that reads them must not be computed without `where`. */
  perUser?: true;
}

export interface TopicDefinition {
  sources: readonly SyncSource[];
  /** Whether what the topic's screens show depends on the household's day (a status, a number of days left, a year). */
  today: boolean;
}

const whole = (table: SQLiteTable): SyncSource => ({
  id: getTableName(table),
  table,
});

const commentsOf = (...types: CommentEntityType[]): SyncSource => ({
  id: `comments:${types.join(",")}`,
  table: comments,
  where: () => inArray(comments.entityType, types),
});

const attachmentsOf = (...types: AttachmentOwnerType[]): SyncSource => ({
  id: `attachments:${types.join(",")}`,
  table: attachments,
  where: () => inArray(attachments.ownerType, types),
});

const ownRows = (
  table: SQLiteTable,
  column: SQLiteColumn,
  label = "mine",
): SyncSource => ({
  id: `${getTableName(table)}:${label}`,
  table,
  where: (userId) => eq(column, userId),
  perUser: true,
});

/** Every cost row a total, a share or a "costs" figure of another screen is worked out from. */
const COST_FIGURES = [
  costEntries,
  costEntryShares,
  costEntryPayers,
  costBooks,
  costBookParticipants,
].map(whole);

/** The rows whose title a document link names its owner by (`documents/owners.ts`). */
const LINK_OWNERS = [
  assets,
  rooms,
  docPages,
  tasks,
  defects,
  serviceLog,
  parts,
  contacts,
  costEntries,
  insurancePolicies,
].map(whole);

/**
 * Which tables stand behind which topic. A topic lists the tables of its own data and every table whose rows its screens
 * show by name, number or link (a task shows its device's name, a part's order list reads the tasks that need it), so the
 * token moves when any of them does. Read it as "what must change for this screen to be out of date", not as "what is
 * stored for it": too much costs a read that was not needed, too little is a screen that stays wrong.
 *
 * Counts and links worked out from other rows (`commentCount`, `stepCount`, `openNoteCount`, the summaries of vehicles and
 * of costs) are why the comments, attachments and notes of a topic are listed with it. A table that two topics both show
 * is listed with both.
 */
export const TOPIC_TABLES: Record<SyncTopic, TopicDefinition> = {
  household: {
    sources: [household, users].map(whole),
    today: false,
  },
  tasks: {
    sources: [
      ...[
        tasks,
        taskState,
        taskCompletions,
        taskPreparations,
        taskPrepCompletions,
        taskSteps,
        taskParts,
        parts,
        assets,
        rooms,
        users,
        appointments,
        assetNotes,
        household,
      ].map(whole),
      commentsOf("task"),
      attachmentsOf("task", "task_step"),
    ],
    today: true,
  },
  appointments: {
    sources: [
      ...[appointments, tasks, assets, contacts, users].map(whole),
      commentsOf("appointment"),
      attachmentsOf("appointment"),
    ],
    today: false,
  },
  assets: {
    sources: [
      ...[
        assets,
        rooms,
        users,
        vehicleDetails,
        odometerReadings,
        assetHints,
        assetNotes,
        serviceLog,
        assetContacts,
        contacts,
        assetParts,
        parts,
        insurancePolicies,
        insurancePolicyAssets,
        tasks,
      ].map(whole),
      ...COST_FIGURES,
      commentsOf("asset", "service_log", "asset_hint"),
      attachmentsOf("asset", "service_log", "asset_hint", "asset_note"),
    ],
    today: true,
  },
  rooms: {
    sources: [whole(rooms), commentsOf("room"), attachmentsOf("room")],
    today: false,
  },
  contacts: {
    sources: [
      ...[contacts, assetContacts, assets].map(whole),
      commentsOf("contact"),
      attachmentsOf("contact"),
    ],
    today: false,
  },
  defects: {
    sources: [
      ...[
        defects,
        defectEvents,
        users,
        rooms,
        assets,
        contacts,
        serviceLog,
        tasks,
      ].map(whole),
      ...COST_FIGURES,
      commentsOf("defect"),
      attachmentsOf("defect"),
    ],
    today: false,
  },
  parts: {
    sources: [
      ...[
        parts,
        assetParts,
        taskParts,
        partMovements,
        users,
        assets,
        tasks,
        taskState,
        taskPreparations,
      ].map(whole),
      commentsOf("part"),
      attachmentsOf("part"),
    ],
    today: true,
  },
  costs: {
    sources: [
      ...COST_FIGURES,
      ...[
        costTags,
        costEntryTags,
        costBudgets,
        costRecurrences,
        settlements,
        aiTasks,
        vehicleDetails,
        users,
        assets,
        rooms,
        defects,
        serviceLog,
        fuelLogs,
        household,
        tasks,
      ].map(whole),
      ownRows(financeSuggestions, financeSuggestions.userId),
      commentsOf("cost"),
      attachmentsOf("cost", "ai_task"),
    ],
    today: true,
  },
  docs: {
    sources: [
      ...[docPages, docPageRevisions, users].map(whole),
      commentsOf("doc_page"),
      attachmentsOf("page"),
    ],
    today: false,
  },
  documents: {
    sources: [
      ...[documentLinks].map(whole),
      {
        id: "external_documents:mine",
        table: externalDocuments,
        where: (userId) =>
          inArray(
            externalDocuments.connectionId,
            sql`(select ${connections.id} from ${connections} where ${connections.userId} = ${userId})`,
          ),
        perUser: true,
      },
      ownRows(documentUploads, documentUploads.userId),
      ...LINK_OWNERS,
    ],
    today: false,
  },
  insurance: {
    sources: [
      ...[
        insurancePolicies,
        insurancePolicyAssets,
        assets,
        contacts,
        tasks,
      ].map(whole),
      commentsOf("insurance_policy"),
      attachmentsOf("insurance_policy"),
    ],
    today: false,
  },
  vehicles: {
    sources: [
      ...[
        vehicleDetails,
        vehicleModels,
        odometerReadings,
        tireSets,
        tireSetEvents,
        fuelLogs,
        assets,
        contacts,
        household,
        tasks,
        taskState,
      ].map(whole),
      ...COST_FIGURES,
      attachmentsOf("tire_set"),
    ],
    today: true,
  },
  notifications: {
    sources: [
      {
        id: "notifications:mine",
        table: notifications,
        where: (userId) =>
          or(eq(notifications.userId, userId), isNull(notifications.userId))!,
        perUser: true,
      },
      ownRows(notificationPrefs, notificationPrefs.userId),
      ownRows(notificationTargets, notificationTargets.userId),
    ],
    today: false,
  },
  floorPlans: {
    sources: [floorPlans, floorPlanRooms, floorPlanAssets, rooms, assets].map(
      whole,
    ),
    today: false,
  },
};

/**
 * Tables that no topic reports, each with the reason. A new table must be in a topic or here: `state.test.ts` fails
 * otherwise, so a table cannot be forgotten.
 */
export const NOT_SYNCED: Record<string, string> = {
  sessions:
    "credentials of the caller's own browsers; no client copy holds them",
  auth_events:
    "an audit log for administrators, never shown in a screen of the apps",
  api_tokens: "credentials, listed by their own session-only endpoints",
  two_factor: "credentials, session-only in the web app",
  recovery_codes: "credentials, session-only in the web app",
  passkeys: "credentials, session-only in the web app",
  idempotency_keys: "bookkeeping of retried requests",
  connections:
    "settings and health of the caller's integrations; the health changes with every sync, so the topics that show what a connection delivers read the delivered rows instead",
  calendar_targets: "calendar sync settings, session-only in the web app",
  calendar_links: "bookkeeping of what was written into a calendar",
  external_document_sync: "bookkeeping of the document cache's sync",
  signals:
    "live readings of other systems; their effect shows in the task verdicts",
  signal_samples: "history of the live readings",
  external_dates:
    "dates read from other systems; their effect shows in the task verdicts",
  pending_reactions: "queue of reactions to hints",
  notification_deliveries: "outward delivery bookkeeping",
  push_subscriptions:
    "the caller's own browsers that receive web push, session-only in the web app",
  ical_feeds: "calendar feed addresses, session-only in the web app",
  guest_links: "guest link addresses, session-only in the web app",
  finance_sync_state: "bookkeeping of the finance sync",
  cost_link_removals: "queue of back-links to remove in the finance system",
};

/**
 * Tables of a topic that are tied to a person by a foreign key that cascades (the row goes with the person) and are the
 * household's data all the same: every member reads them, so they are not filtered by the caller (`ownRows`). Each with the
 * reason. A table that is tied to a person this way and is on neither this list nor read with `ownRows` fails
 * `state.test.ts`, so a table of one person's own data cannot be added to a topic without a filter by accident. A key that is
 * set to null or restricts when the person goes (`created_by`, `paid_by_user_id`, the `user_id` of a comment or a
 * completion) only records who did something to shared data and needs no entry here.
 */
export const SHARED_DESPITE_OWNER_COLUMN: Record<string, string> = {
  cost_book_participants:
    "who takes part in a cost book: the book's own data, the same for every member; the row goes with its person only because a participant without one means nothing",
  cost_entry_shares:
    "a member's part of a cost entry: part of the shared entry and of everybody's balances, deleted with the person because a part without one means nothing",
  cost_entry_payers:
    "what a member paid towards a cost entry: part of the shared entry and of everybody's balances, deleted with the person because a payment without one means nothing",
};

/** Tables of a topic that have no timestamp of their own: only the number of rows is read. Their parent row is written with them. */
export const COUNT_ONLY_TABLES: readonly string[] = [
  "cost_entry_payers",
  "cost_entry_shares",
  "cost_entry_tags",
  "insurance_policy_assets",
];

export interface SyncState {
  today: string;
  topics: Record<string, string>;
}

type Reader = Pick<ServiceContext, "db">;

function statOf(ctx: Reader, source: SyncSource, userId: string): string {
  const columns = getTableColumns(source.table) as Record<
    string,
    SQLiteColumn | undefined
  >;
  const stamp = columns.updatedAt ?? columns.createdAt;
  const row = ctx.db
    .select({
      rows: sql<number>`count(*)`,
      newest: stamp ? sql<number | null>`max(${stamp})` : sql<null>`null`,
    })
    .from(source.table)
    .where(source.where?.(userId))
    .get();
  return `${row?.rows ?? 0}.${row?.newest ?? 0}`;
}

const tokenOf = (topic: string, stats: string[], today: string | null) =>
  createHash("sha256")
    .update(JSON.stringify([topic, stats, today]))
    .digest("hex")
    .slice(0, 16);

/**
 * One opaque token per topic: a hash of the number of rows and the newest change time of every table behind it
 * (`TOPIC_TABLES`), plus the household's day for a topic that shows something relative to it. Aggregates only, no row is
 * loaded; a table several topics read is read once. What belongs to a person is filtered by `userId`.
 */
export function syncState(
  ctx: Reader,
  userId: string,
  today: string,
): SyncState {
  const stats = new Map<string, string>();
  const statFor = (source: SyncSource) => {
    let stat = stats.get(source.id);
    if (stat === undefined) {
      stat = statOf(ctx, source, userId);
      stats.set(source.id, stat);
    }
    return stat;
  };
  const topics: Record<string, string> = {};
  for (const topic of SYNC_TOPICS) {
    const definition = TOPIC_TABLES[topic];
    topics[topic] = tokenOf(
      topic,
      definition.sources.map(statFor),
      definition.today ? today : null,
    );
  }
  return { today, topics };
}
