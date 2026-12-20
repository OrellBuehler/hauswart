import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { externalDocuments } from "#lib/server/db.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { makeConnection } from "#lib/testing/documents.ts";
import { markInvisible, upsertDocuments } from "./cache";
import type { ExternalDocumentMeta } from "./provider";

const T0 = 1_800_000_000_000;

const meta = (
  over: Partial<ExternalDocumentMeta> = {},
): ExternalDocumentMeta => ({
  externalId: 7,
  title: "Boiler service contract",
  createdDate: "2026-03-01",
  modifiedAt: "2026-03-02T10:00:00Z",
  correspondentId: 3,
  correspondentName: "Acme Heating",
  tagIds: [1, 2],
  tagNames: ["receipt", "boiler"],
  mimeType: "application/pdf",
  pageCount: 2,
  noteCount: 0,
  warrantyUntil: "2028-03-01",
  warrantyExtendedUntil: null,
  ...over,
});

describe("the document cache", () => {
  const test = useTestDB();
  const row = (connectionId: string) =>
    test.db
      .select()
      .from(externalDocuments)
      .where(eq(externalDocuments.connectionId, connectionId))
      .get()!;

  async function setup() {
    const user = await createTestUser();
    return makeConnection(test.db, user.id);
  }

  it("keeps updatedAt of a document that is read again unchanged, and moves syncedAt", async () => {
    const connection = await setup();
    upsertDocuments({ db: test.db, now: T0 }, connection.id, "paperless", [
      meta(),
    ]);
    const first = row(connection.id);
    expect(first.updatedAt.getTime()).toBe(T0);
    upsertDocuments(
      { db: test.db, now: T0 + 30 * 60_000 },
      connection.id,
      "paperless",
      [meta()],
    );
    const again = row(connection.id);
    expect(again.updatedAt).toEqual(first.updatedAt);
    expect(again.syncedAt.getTime()).toBe(T0 + 30 * 60_000);
  });

  it("moves updatedAt when the document changed", async () => {
    const connection = await setup();
    upsertDocuments({ db: test.db, now: T0 }, connection.id, "paperless", [
      meta(),
    ]);
    for (const [i, change] of [
      { title: "Boiler service contract 2026" },
      { tagIds: [1, 2, 5] },
      { warrantyUntil: "2029-03-01" },
      { noteCount: 1 },
    ].entries()) {
      const now = T0 + (i + 1) * 60_000;
      upsertDocuments({ db: test.db, now }, connection.id, "paperless", [
        meta(change),
      ]);
      expect(
        row(connection.id).updatedAt.getTime(),
        JSON.stringify(change),
      ).toBe(now);
      upsertDocuments(
        { db: test.db, now: now + 1 },
        connection.id,
        "paperless",
        [meta(change)],
      );
      expect(row(connection.id).updatedAt.getTime()).toBe(now);
    }
  });

  it("moves updatedAt when a document becomes invisible, and not when it stays so", async () => {
    const connection = await setup();
    upsertDocuments({ db: test.db, now: T0 }, connection.id, "paperless", [
      meta(),
    ]);
    markInvisible(
      { db: test.db, now: T0 + 1000 },
      connection.id,
      "paperless",
      [7],
    );
    expect(row(connection.id)).toMatchObject({
      ownerVisible: false,
      title: "",
    });
    expect(row(connection.id).updatedAt.getTime()).toBe(T0 + 1000);
    markInvisible(
      { db: test.db, now: T0 + 2000 },
      connection.id,
      "paperless",
      [7],
    );
    expect(row(connection.id).updatedAt.getTime()).toBe(T0 + 1000);
    expect(row(connection.id).syncedAt.getTime()).toBe(T0 + 2000);
  });
});
