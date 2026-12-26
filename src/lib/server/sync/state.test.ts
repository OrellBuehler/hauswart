import { eq, getTableColumns, getTableName, is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_OWNER_TYPES,
  COMMENT_ENTITY_TYPES,
  SYNC_TOPICS,
  type SyncTopic,
} from "#lib/api/enums.ts";
import {
  assets,
  attachments,
  comments,
  contacts,
  financeSuggestions,
  notificationPrefs,
  notificationTargets,
  parts,
  rooms,
} from "#lib/server/db.ts";
import { createNotification } from "#lib/server/notifications/notifications.ts";
import * as schema from "#lib/server/schema.ts";
import type { DB } from "#lib/server/db.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import {
  cacheDocument,
  linkDocument,
  makeAsset,
  makeConnection,
} from "#lib/testing/documents.ts";
import {
  COUNT_ONLY_TABLES,
  NOT_SYNCED,
  SHARED_DESPITE_OWNER_COLUMN,
  syncState,
  TOPIC_TABLES,
} from "./state";

const TODAY = "2026-06-15";
const OLD = new Date(1_700_000_000_000);

const schemaTables: SQLiteTable[] = [];
for (const value of Object.values(schema as Record<string, unknown>)) {
  if (is(value, SQLiteTable)) schemaTables.push(value);
}
const tableNames = schemaTables.map((t) => getTableName(t));

const topicsOf = (table: SQLiteTable): SyncTopic[] =>
  SYNC_TOPICS.filter((topic) =>
    TOPIC_TABLES[topic].sources.some((s) => s.table === table),
  );

describe("the table to topic mapping", () => {
  it("has a definition for every topic and none besides", () => {
    expect(Object.keys(TOPIC_TABLES).sort()).toEqual([...SYNC_TOPICS].sort());
    for (const topic of SYNC_TOPICS) {
      expect(TOPIC_TABLES[topic].sources.length, topic).toBeGreaterThan(0);
    }
  });

  it("puts every table of the schema in a topic or on the list of tables that are not synced", () => {
    const mapped = new Set(
      SYNC_TOPICS.flatMap((topic) =>
        TOPIC_TABLES[topic].sources.map((s) => getTableName(s.table)),
      ),
    );
    const missing = tableNames.filter(
      (name) => !mapped.has(name) && !(name in NOT_SYNCED),
    );
    expect(
      missing,
      `table(s) in no sync topic: add them to TOPIC_TABLES, or to NOT_SYNCED with the reason (src/lib/server/sync/state.ts)`,
    ).toEqual([]);
  });

  it("never lists a table in both places, and only tables that exist as not synced", () => {
    const mapped = new Set(
      SYNC_TOPICS.flatMap((topic) =>
        TOPIC_TABLES[topic].sources.map((s) => getTableName(s.table)),
      ),
    );
    for (const [name, reason] of Object.entries(NOT_SYNCED)) {
      expect(tableNames, name).toContain(name);
      expect(mapped.has(name), `${name} is also in a topic`).toBe(false);
      expect(reason.length, name).toBeGreaterThan(10);
    }
  });

  it("reads a change time from every table behind a topic but the listed ones", () => {
    const without = new Set<string>();
    for (const topic of SYNC_TOPICS) {
      for (const source of TOPIC_TABLES[topic].sources) {
        const columns = getTableColumns(source.table) as Record<
          string,
          unknown
        >;
        if (!columns.updatedAt && !columns.createdAt) {
          without.add(getTableName(source.table));
        }
      }
    }
    expect([...without].sort()).toEqual(
      [...COUNT_ONLY_TABLES]
        .filter((name) => !schemaHas(name, "updatedAt", "createdAt"))
        .sort(),
    );
  });

  describe("what belongs to one person", () => {
    // A row that goes with its person (a foreign key to a user or to one of their connections that cascades) is that person's
    // own, or a share of household data that is meaningless without them. A key that is set to null or restricts keeps the row
    // when the person leaves: it only records who did something to the household's data (created_by, paid_by, user_id of a
    // comment or a completion), and the household sees it all the same.
    const ownerTables = new Set(["users", "connections"]);
    const ownerColumns = (table: SQLiteTable): string[] =>
      getTableConfig(table).foreignKeys.flatMap((foreignKey) => {
        const reference = foreignKey.reference();
        return foreignKey.onDelete === "cascade" &&
          ownerTables.has(getTableName(reference.foreignTable))
          ? reference.columns.map((column) => column.name)
          : [];
      });
    const sourcesOf = (name: string) =>
      SYNC_TOPICS.flatMap((topic) =>
        TOPIC_TABLES[topic].sources
          .filter((source) => getTableName(source.table) === name)
          .map((source) => ({ topic, source })),
      );
    const inTopics = [
      ...new Set(
        SYNC_TOPICS.flatMap((topic) =>
          TOPIC_TABLES[topic].sources.map((s) => getTableName(s.table)),
        ),
      ),
    ];

    it("tells a row that goes with its person from one that only records who did something", () => {
      expect(ownerColumns(schema.notifications)).toEqual(["user_id"]);
      expect(ownerColumns(schema.externalDocuments)).toEqual(["connection_id"]);
      expect(ownerColumns(schema.financeSuggestions).sort()).toEqual([
        "connection_id",
        "user_id",
      ]);
      // Shared data that names a person: the key is set to null (or restricts) when the person goes.
      for (const table of [
        schema.costEntries,
        schema.settlements,
        schema.comments,
        schema.taskCompletions,
        schema.defects,
        schema.aiTasks,
        schema.documentLinks,
      ]) {
        expect(ownerColumns(table), getTableName(table)).toEqual([]);
      }
    });

    it("reads every such table through a filter on the caller, or says why it is shared", () => {
      for (const name of inTopics) {
        const table = schemaTables.find((t) => getTableName(t) === name)!;
        const owners = ownerColumns(table);
        for (const { topic, source } of sourcesOf(name)) {
          const where = `${topic}: ${name}`;
          if (source.perUser) {
            expect(source.where, where).toBeDefined();
            expect(
              owners,
              `${where} is read for one person but nothing ties its rows to a person`,
            ).not.toEqual([]);
          } else if (owners.length > 0) {
            expect(
              name in SHARED_DESPITE_OWNER_COLUMN,
              `${where}: ${owners.join(", ")} ties its rows to a person, but ${name} is read for everybody. ` +
                `Read it with ownRows(...) (and a where on the caller), or, when it is household data after all, add it to SHARED_DESPITE_OWNER_COLUMN with the reason (src/lib/server/sync/state.ts)`,
            ).toBe(true);
          }
        }
      }
    });

    it("reads a table the same way in every topic: for one person everywhere, or for everybody everywhere", () => {
      for (const name of inTopics) {
        const flags = new Set(
          sourcesOf(name).map(({ source }) => !!source.perUser),
        );
        expect(flags.size, name).toBe(1);
      }
    });

    it("lists as shared only tables that a topic shows, that name a person, and are read for everybody", () => {
      for (const [name, reason] of Object.entries(
        SHARED_DESPITE_OWNER_COLUMN,
      )) {
        const table = schemaTables.find((t) => getTableName(t) === name);
        expect(table, `${name} is no table`).toBeDefined();
        expect(ownerColumns(table!), `${name} has no such column`).not.toEqual(
          [],
        );
        const sources = sourcesOf(name);
        expect(sources, `${name} is in no topic`).not.toEqual([]);
        for (const { topic, source } of sources) {
          expect(source.perUser, `${topic}: ${name}`).toBeUndefined();
        }
        expect(reason.length, name).toBeGreaterThan(10);
      }
    });
  });

  it("covers every kind of comment and every owner of an attachment", () => {
    const filtered = (table: SQLiteTable, ids: readonly string[]) =>
      ids.filter(
        (id) =>
          !SYNC_TOPICS.some((topic) =>
            TOPIC_TABLES[topic].sources.some(
              (s) =>
                s.table === table &&
                s.id.split(":")[1]?.split(",").includes(id),
            ),
          ),
      );
    expect(filtered(comments, COMMENT_ENTITY_TYPES)).toEqual([]);
    expect(filtered(attachments, ATTACHMENT_OWNER_TYPES)).toEqual([]);
  });

  it("names a source the same way wherever it is read, so it is counted once", () => {
    const seen = new Map<string, SQLiteTable>();
    for (const topic of SYNC_TOPICS) {
      for (const source of TOPIC_TABLES[topic].sources) {
        const earlier = seen.get(source.id);
        if (earlier) expect(earlier, source.id).toBe(source.table);
        seen.set(source.id, source.table);
      }
    }
  });
});

function schemaHas(name: string, ...columns: string[]): boolean {
  const table = schemaTables.find((t) => getTableName(t) === name);
  if (!table) return false;
  const present = getTableColumns(table) as Record<string, unknown>;
  return columns.some((c) => present[c]);
}

describe("syncState", () => {
  const test = useTestDB();
  const ctx = () => ({ db: test.db as DB });

  async function setup() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    return { anna, ben };
  }
  const state = (userId: string, today = TODAY) =>
    syncState(ctx(), userId, today);
  const moved = (before: ReturnType<typeof state>, after: typeof before) =>
    SYNC_TOPICS.filter((t) => before.topics[t] !== after.topics[t]).sort();

  const room = (name = "Bad") =>
    test.db
      .insert(rooms)
      .values({ name, slug: name.toLowerCase() })
      .returning()
      .get();

  it("answers a token for every topic and the day", async () => {
    const { anna } = await setup();
    const s = state(anna.id);
    expect(s.today).toBe(TODAY);
    expect(Object.keys(s.topics).sort()).toEqual([...SYNC_TOPICS].sort());
    for (const token of Object.values(s.topics)) {
      expect(token).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it("changes nothing while nothing changes", async () => {
    const { anna } = await setup();
    room();
    expect(state(anna.id)).toEqual(state(anna.id));
  });

  it("moves the topics that show a table on an insert, and only those", async () => {
    const { anna } = await setup();
    const before = state(anna.id);
    room();
    expect(moved(before, state(anna.id))).toEqual(topicsOf(rooms).sort());
    expect(topicsOf(rooms).sort()).toEqual([
      "assets",
      "costs",
      "defects",
      "documents",
      "floorPlans",
      "rooms",
      "tasks",
    ]);
  });

  it("moves the topics on an update, even when a row other than the newest was changed", async () => {
    const { anna } = await setup();
    const first = room("Bad");
    room("Küche");
    test.db
      .update(rooms)
      .set({ updatedAt: OLD })
      .where(eq(rooms.id, first.id))
      .run();
    const before = state(anna.id);
    test.db
      .update(rooms)
      .set({ notes: "Fenster klemmt" })
      .where(eq(rooms.id, first.id))
      .run();
    const after = state(anna.id);
    expect(moved(before, after)).toEqual(topicsOf(rooms).sort());
  });

  it("moves the topics on a hard delete, also of a row that is not the newest", async () => {
    const { anna } = await setup();
    const older = room("Bad");
    room("Küche");
    test.db
      .update(rooms)
      .set({ updatedAt: OLD })
      .where(eq(rooms.id, older.id))
      .run();
    const before = state(anna.id);
    test.db.delete(rooms).where(eq(rooms.id, older.id)).run();
    expect(moved(before, state(anna.id))).toEqual(topicsOf(rooms).sort());
  });

  it("leaves the other topics alone for a contact, a part and a device", async () => {
    const { anna } = await setup();
    const before = state(anna.id);
    test.db
      .insert(contacts)
      .values({ kind: "installer", name: "Muster AG" })
      .run();
    expect(moved(before, state(anna.id))).toEqual(topicsOf(contacts).sort());
    expect(topicsOf(contacts)).not.toContain("notifications");

    const afterContact = state(anna.id);
    test.db.insert(parts).values({ name: "Dichtung", currency: "CHF" }).run();
    expect(moved(afterContact, state(anna.id))).toEqual(topicsOf(parts).sort());

    const afterPart = state(anna.id);
    makeAsset(ctx(), { name: "Boiler" });
    expect(moved(afterPart, state(anna.id))).toEqual(topicsOf(assets).sort());
  });

  describe("comments and attachments belong to the topic of what they hang on", () => {
    it("moves the tasks topic for a comment on a task and no other that is not shown with it", async () => {
      const { anna } = await setup();
      const before = state(anna.id);
      test.db
        .insert(comments)
        .values({
          entityType: "task",
          entityId: "t1",
          userId: anna.id,
          bodyMd: "Hallo",
        })
        .run();
      const after = state(anna.id);
      expect(moved(before, after)).toEqual(["tasks"]);
    });

    it("moves the docs topic for a file of a page and the assets topic for one of a hint", async () => {
      const { anna } = await setup();
      const upload = (ownerType: "page" | "asset_hint", ownerId: string) =>
        test.db
          .insert(attachments)
          .values({
            sha256: `${ownerType}${ownerId}`.padEnd(64, "0"),
            path: "aa/bb",
            mime: "image/png",
            size: 10,
            filename: "a.png",
            ownerType,
            ownerId,
          })
          .run();
      const before = state(anna.id);
      upload("page", "p1");
      const afterPage = state(anna.id);
      expect(moved(before, afterPage)).toEqual(["docs"]);
      upload("asset_hint", "h1");
      expect(moved(afterPage, state(anna.id))).toEqual(["assets"]);
    });
  });

  describe("topics that depend on the day", () => {
    it("moves exactly those when the day changes", async () => {
      const { anna } = await setup();
      const today = state(anna.id, "2026-06-15");
      const tomorrow = state(anna.id, "2026-06-16");
      expect(tomorrow.today).toBe("2026-06-16");
      expect(moved(today, tomorrow)).toEqual(
        ["assets", "costs", "parts", "tasks", "vehicles"].sort(),
      );
      const dated = SYNC_TOPICS.filter((t) => TOPIC_TABLES[t].today).sort();
      expect(dated).toEqual(["assets", "costs", "parts", "tasks", "vehicles"]);
    });

    it("gives the same tokens again for the same day", async () => {
      const { anna } = await setup();
      expect(state(anna.id, "2026-06-15")).toEqual(
        state(anna.id, "2026-06-15"),
      );
    });
  });

  describe("what belongs to a person", () => {
    const notification = (userId: string | null, key: string) =>
      createNotification(
        { db: test.db, now: Date.now() },
        {
          userId,
          kind: "info",
          taskId: null,
          dedupeKey: key,
          titleKey: "notification_info",
          params: {},
          url: null,
        },
      );

    it("moves a person's notifications token for their own and for household-wide ones, not for another person's", async () => {
      const { anna, ben } = await setup();
      const before = { anna: state(anna.id), ben: state(ben.id) };
      notification(ben.id, "k1");
      expect(moved(before.anna, state(anna.id))).toEqual([]);
      expect(moved(before.ben, state(ben.id))).toEqual(["notifications"]);

      const mid = { anna: state(anna.id), ben: state(ben.id) };
      notification(null, "k2");
      expect(moved(mid.anna, state(anna.id))).toEqual(["notifications"]);
      expect(moved(mid.ben, state(ben.id))).toEqual(["notifications"]);

      const late = { anna: state(anna.id), ben: state(ben.id) };
      notification(anna.id, "k3");
      expect(moved(late.anna, state(anna.id))).toEqual(["notifications"]);
      expect(moved(late.ben, state(ben.id))).toEqual([]);
    });

    it("moves the token for a person's own settings only", async () => {
      const { anna, ben } = await setup();
      const before = { anna: state(anna.id), ben: state(ben.id) };
      test.db
        .insert(notificationPrefs)
        .values({ userId: ben.id, pushEnabled: false, pushStages: [] })
        .run();
      test.db
        .insert(notificationTargets)
        .values({
          userId: ben.id,
          channel: "ha_notify",
          target: "mobile_app_example_phone",
        })
        .run();
      expect(moved(before.anna, state(anna.id))).toEqual([]);
      expect(moved(before.ben, state(ben.id))).toEqual(["notifications"]);
    });

    it("reads a person's documents through their own connection only", async () => {
      const { anna, ben } = await setup();
      const connection = makeConnection(test.db, ben.id);
      const before = { anna: state(anna.id), ben: state(ben.id) };
      cacheDocument(test.db, connection.id, 1, { title: "Rechnung" });
      expect(moved(before.anna, state(anna.id))).toEqual([]);
      expect(moved(before.ben, state(ben.id))).toEqual(["documents"]);
    });

    it("moves everybody's documents token for a link, which is the household's", async () => {
      const { anna, ben } = await setup();
      const connection = makeConnection(test.db, ben.id);
      cacheDocument(test.db, connection.id, 1);
      const asset = makeAsset(ctx(), { name: "Boiler" });
      const before = { anna: state(anna.id), ben: state(ben.id) };
      linkDocument(test.db, { externalId: 1, ownerId: asset.id });
      expect(moved(before.anna, state(anna.id))).toEqual(["documents"]);
      expect(moved(before.ben, state(ben.id))).toEqual(["documents"]);
    });

    it("keeps finance suggestions to the person they were offered to", async () => {
      const { anna, ben } = await setup();
      const connection = makeConnection(test.db, ben.id);
      const before = { anna: state(anna.id), ben: state(ben.id) };
      test.db
        .insert(financeSuggestions)
        .values({
          connectionId: connection.id,
          userId: ben.id,
          kind: "cost",
          providerRef: "tx:1",
          payloadJson: {},
          billRefsJson: [],
        })
        .run();
      expect(moved(before.anna, state(anna.id))).toEqual([]);
      expect(moved(before.ben, state(ben.id))).toEqual(["costs"]);
    });
  });
});
