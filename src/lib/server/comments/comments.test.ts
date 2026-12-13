import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createAsset, deleteAsset } from "#lib/server/assets/assets.ts";
import { createContact, deleteContact } from "#lib/server/contacts/contacts.ts";
import { createContactRequestSchema } from "#lib/api/schemas/contacts.ts";
import { createDefect, deleteDefect } from "#lib/server/defects/defects.ts";
import { createHint, deleteHint } from "#lib/server/hints/hints.ts";
import { createPageRequestSchema } from "#lib/api/schemas/docs.ts";
import { shutdownMarkdownWorkers } from "#lib/server/docs/markdown-runner.ts";
import {
  createPage,
  deletePage,
  getPage,
  listPages,
} from "#lib/server/docs/pages.ts";
import { comments, notifications } from "#lib/server/db.ts";
import * as markdown from "#lib/server/docs/markdown.ts";
import {
  registerNotificationChannel,
  type DeliverableNotification,
} from "#lib/server/notifications/channels.ts";
import { createPart, deletePart } from "#lib/server/parts/parts.ts";
import { createRoom, deleteRoom } from "#lib/server/rooms/rooms.ts";
import {
  createEntry,
  deleteEntry,
} from "#lib/server/service-log/service-log.ts";
import { createTask, deleteTask } from "#lib/server/tasks/tasks.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { at, ctxAt, makeTask, taskInput } from "#lib/testing/domain.ts";
import {
  allCommentsOf,
  countCommentsOf,
  createComment,
  deleteComment,
  listComments,
  updateComment,
  type Viewer,
} from "./comments";
import { commentableOf, registerCommentable } from "./registry";
import { createDefectRequestSchema } from "#lib/api/schemas/defects.ts";
import { createHintRequestSchema } from "#lib/api/schemas/hints.ts";
import { createPartRequestSchema } from "#lib/api/schemas/parts.ts";
import { createServiceLogRequestSchema } from "#lib/api/schemas/service-log.ts";

afterEach(() => {
  vi.restoreAllMocks();
  shutdownMarkdownWorkers();
});

describe("comments", () => {
  const test = useTestDB();
  const ctx = (now?: number) => ctxAt(test.db, now);
  const page = { limit: 50 };
  const viewerOf = (u: { id: string; role: "admin" | "member" }): Viewer => ({
    id: u.id,
    role: u.role,
  });
  const everyone = async () => ({
    anna: await createTestUser({ displayName: "Anna", username: "anna" }),
    ben: await createTestUser({ displayName: "Ben", username: "ben" }),
    root: await createTestUser({
      displayName: "Root",
      username: "root",
      role: "admin",
    }),
  });

  it("adds comments to a task, oldest first, with the author", async () => {
    const { anna, ben } = await everyone();
    const task = await makeTask(ctx());
    const target = { entityType: "task" as const, entityId: task.id };
    await createComment(ctx(at("2026-06-15", "09:00")), viewerOf(anna), {
      ...target,
      bodyMd: "Erster",
    });
    await createComment(ctx(at("2026-06-15", "10:00")), viewerOf(ben), {
      ...target,
      bodyMd: "Zweiter **fett**",
    });
    const { items } = await listComments(ctx(), viewerOf(anna), target, page);
    expect(items.map((c) => c.bodyMd)).toEqual(["Erster", "Zweiter **fett**"]);
    expect(items[0]).toMatchObject({
      entityType: "task",
      entityId: task.id,
      author: { id: anna.id, displayName: "Anna" },
      editedAt: null,
      deleted: false,
    });
  });

  it("orders comments of the same instant by when they were written", async () => {
    const { anna } = await everyone();
    const task = await makeTask(ctx());
    const target = { entityType: "task" as const, entityId: task.id };
    for (const n of ["1", "2", "3"])
      await createComment(ctx(), viewerOf(anna), { ...target, bodyMd: n });
    expect(
      (await listComments(ctx(), viewerOf(anna), target, page)).items.map(
        (c) => c.bodyMd,
      ),
    ).toEqual(["1", "2", "3"]);
  });

  it("pages with a cursor", async () => {
    const { anna } = await everyone();
    const task = await makeTask(ctx());
    const target = { entityType: "task" as const, entityId: task.id };
    for (const n of ["1", "2", "3"])
      await createComment(ctx(), viewerOf(anna), { ...target, bodyMd: n });
    const first = await listComments(ctx(), viewerOf(anna), target, {
      limit: 2,
    });
    const second = await listComments(ctx(), viewerOf(anna), target, {
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(first.items.map((c) => c.bodyMd)).toEqual(["1", "2"]);
    expect(second.items.map((c) => c.bodyMd)).toEqual(["3"]);
    expect(second.nextCursor).toBeNull();
  });

  it("keeps threads of different entities apart", async () => {
    const { anna } = await everyone();
    const a = await makeTask(ctx());
    const b = await makeTask(ctx(), { title: "Anderes" });
    await createComment(ctx(), viewerOf(anna), {
      entityType: "task",
      entityId: a.id,
      bodyMd: "a",
    });
    expect(
      (
        await listComments(
          ctx(),
          viewerOf(anna),
          { entityType: "task", entityId: b.id },
          page,
        )
      ).items,
    ).toEqual([]);
    expect(
      await allCommentsOf(ctx(), viewerOf(anna), "task", a.id),
    ).toHaveLength(1);
  });

  it("answers 404 for an unknown entity and for a type nobody registered", async () => {
    const { anna } = await everyone();
    await expect(
      createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: "nope",
        bodyMd: "x",
      }),
    ).rejects.toThrow(/not found/i);
    await expect(
      listComments(
        ctx(),
        viewerOf(anna),
        { entityType: "defect", entityId: "nope" },
        page,
      ),
    ).rejects.toThrow(/not found/i);
    const original = commentableOf("doc_page")!;
    registerCommentable("doc_page", original)();
    try {
      expect(commentableOf("doc_page")).toBeUndefined();
      await expect(
        createComment(ctx(), viewerOf(anna), {
          entityType: "doc_page",
          entityId: "x",
          bodyMd: "x",
        }),
      ).rejects.toThrow(/not found/i);
    } finally {
      registerCommentable("doc_page", original);
    }
  });

  it("lets a domain register its own entity type", async () => {
    const { anna } = await everyone();
    const original = commentableOf("doc_page")!;
    const off = registerCommentable("doc_page", {
      exists: (_db, id) => id === "page-1",
      title: () => "Handbuch",
      url: (_db, id) => `/docs/${id}`,
    });
    const comment = await createComment(ctx(), viewerOf(anna), {
      entityType: "doc_page",
      entityId: "page-1",
      bodyMd: "Hi",
    });
    expect(comment.entityType).toBe("doc_page");
    await expect(
      createComment(ctx(), viewerOf(anna), {
        entityType: "doc_page",
        entityId: "page-2",
        bodyMd: "x",
      }),
    ).rejects.toThrow(/not found/i);
    off();
    registerCommentable("doc_page", original);
  });

  describe("editing", () => {
    it("lets only the author edit, and records the edit time", async () => {
      const { anna, ben, root } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(
        ctx(at("2026-06-15", "09:00")),
        viewerOf(anna),
        { entityType: "task", entityId: task.id, bodyMd: "alt" },
      );
      const edited = await updateComment(
        ctx(at("2026-06-20", "09:00")),
        viewerOf(anna),
        c.id,
        "neu",
      );
      expect(edited).toMatchObject({
        bodyMd: "neu",
        editedAt: new Date(at("2026-06-20", "09:00")),
        canEdit: true,
      });
      await expect(
        updateComment(ctx(), viewerOf(ben), c.id, "x"),
      ).rejects.toThrow(/author/);
      await expect(
        updateComment(ctx(), viewerOf(root), c.id, "x"),
      ).rejects.toThrow(/author/);
      await expect(
        updateComment(ctx(), viewerOf(anna), "nope", "x"),
      ).rejects.toThrow(/not found/i);
    });

    it("tells the viewer what they may do", async () => {
      const { anna, ben, root } = await everyone();
      const task = await makeTask(ctx());
      const target = { entityType: "task" as const, entityId: task.id };
      await createComment(ctx(), viewerOf(anna), { ...target, bodyMd: "x" });
      const flags = async (v: Viewer) => {
        const [c] = (await listComments(ctx(), v, target, page)).items;
        return [c.canEdit, c.canDelete];
      };
      expect(await flags(viewerOf(anna))).toEqual([true, true]);
      expect(await flags(viewerOf(ben))).toEqual([false, false]);
      expect(await flags(viewerOf(root))).toEqual([false, true]);
    });
  });

  describe("deleting", () => {
    it("soft-deletes: the thread keeps its place, the text is gone", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const target = { entityType: "task" as const, entityId: task.id };
      await createComment(ctx(at("2026-06-15", "09:00")), viewerOf(anna), {
        ...target,
        bodyMd: "eins",
      });
      const second = await createComment(
        ctx(at("2026-06-15", "10:00")),
        viewerOf(anna),
        { ...target, bodyMd: "geheim" },
      );
      await createComment(ctx(at("2026-06-15", "11:00")), viewerOf(anna), {
        ...target,
        bodyMd: "drei",
      });
      deleteComment(ctx(), viewerOf(anna), second.id);
      const { items } = await listComments(ctx(), viewerOf(anna), target, page);
      expect(items.map((c) => [c.bodyMd, c.deleted])).toEqual([
        ["eins", false],
        ["", true],
        ["drei", false],
      ]);
      expect(items[1]).toMatchObject({ canEdit: false, canDelete: false });
    });

    it("lets the author and administrators delete, nobody else", async () => {
      const { anna, ben, root } = await everyone();
      const task = await makeTask(ctx());
      const target = { entityType: "task" as const, entityId: task.id };
      const c1 = await createComment(ctx(), viewerOf(anna), {
        ...target,
        bodyMd: "1",
      });
      const c2 = await createComment(ctx(), viewerOf(anna), {
        ...target,
        bodyMd: "2",
      });
      expect(() => deleteComment(ctx(), viewerOf(ben), c1.id)).toThrow(
        /author/,
      );
      deleteComment(ctx(), viewerOf(anna), c1.id);
      deleteComment(ctx(), viewerOf(root), c2.id);
      expect(
        (await listComments(ctx(), viewerOf(anna), target, page)).items.every(
          (c) => c.deleted,
        ),
      ).toBe(true);
      expect(() => deleteComment(ctx(), viewerOf(anna), "nope")).toThrow(
        /not found/i,
      );
    });

    it("deleting twice is fine, editing a deleted comment is a conflict", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "x",
      });
      deleteComment(ctx(), viewerOf(anna), c.id);
      deleteComment(ctx(), viewerOf(anna), c.id);
      await expect(
        updateComment(ctx(), viewerOf(anna), c.id, "y"),
      ).rejects.toThrow(/deleted/);
    });

    it("an author whose account is gone shows as unknown and only admins may delete", async () => {
      const { anna, root } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "x",
      });
      const { users } = await import("#lib/server/db.ts");
      test.db.delete(users).where(eq(users.id, anna.id)).run();
      const [item] = (
        await listComments(
          ctx(),
          viewerOf(root),
          { entityType: "task", entityId: task.id },
          page,
        )
      ).items;
      expect(item).toMatchObject({
        id: c.id,
        author: null,
        canEdit: false,
        canDelete: true,
      });
    });
  });

  describe("cleanup when the entity is deleted", () => {
    const comment = async (
      entityType: Parameters<typeof createComment>[2]["entityType"],
      entityId: string,
    ) => {
      const user = await createTestUser();
      await createComment(ctx(), viewerOf(user), {
        entityType,
        entityId,
        bodyMd: "Hallo",
      });
      const dead = await createComment(ctx(), viewerOf(user), {
        entityType,
        entityId,
        bodyMd: "weg",
      });
      deleteComment(ctx(), viewerOf(user), dead.id);
      expect(countCommentsOf(ctx(), entityType, entityId)).toBe(2);
    };

    it("task", async () => {
      const task = await makeTask(ctx());
      await comment("task", task.id);
      deleteTask(ctx(), task.id);
      expect(countCommentsOf(ctx(), "task", task.id)).toBe(0);
    });

    it("defect", async () => {
      const defect = await createDefect(
        ctx(),
        createDefectRequestSchema.parse({ title: "Riss" }),
        null,
      );
      await comment("defect", defect.id);
      deleteDefect(ctx(), defect.id);
      expect(countCommentsOf(ctx(), "defect", defect.id)).toBe(0);
    });

    it("asset, with the comments of its service log and hints", async () => {
      const asset = createAsset(ctx(), {
        kind: "device",
        name: "Boiler",
        showOnEmergency: false,
      });
      const log = createEntry(
        ctx(),
        asset.id,
        createServiceLogRequestSchema.parse({ title: "Service" }),
        null,
      );
      const hint = createHint(
        ctx(),
        asset.id,
        createHintRequestSchema.parse({ title: "Tipp" }),
      );
      await comment("asset", asset.id);
      await comment("service_log", log.id);
      await comment("asset_hint", hint.id);
      deleteAsset(ctx(), asset.id);
      expect(countCommentsOf(ctx(), "asset", asset.id)).toBe(0);
      expect(countCommentsOf(ctx(), "service_log", log.id)).toBe(0);
      expect(countCommentsOf(ctx(), "asset_hint", hint.id)).toBe(0);
    });

    it("service log entry and hint on their own", async () => {
      const asset = createAsset(ctx(), {
        kind: "device",
        name: "Boiler",
        showOnEmergency: false,
      });
      const log = createEntry(
        ctx(),
        asset.id,
        createServiceLogRequestSchema.parse({ title: "Service" }),
        null,
      );
      const hint = createHint(
        ctx(),
        asset.id,
        createHintRequestSchema.parse({ title: "Tipp" }),
      );
      await comment("service_log", log.id);
      await comment("asset_hint", hint.id);
      deleteEntry(ctx(), asset.id, log.id);
      deleteHint(ctx(), hint.id);
      expect(countCommentsOf(ctx(), "service_log", log.id)).toBe(0);
      expect(countCommentsOf(ctx(), "asset_hint", hint.id)).toBe(0);
    });

    it("room, part and contact", async () => {
      const room = createRoom(ctx(), { name: "Küche" });
      const part = createPart(
        ctx(),
        createPartRequestSchema.parse({ name: "Filter" }),
        null,
      );
      const contact = createContact(
        ctx(),
        createContactRequestSchema.parse({ name: "Muster AG" }),
      );
      await comment("room", room.id);
      await comment("part", part.id);
      await comment("contact", contact.id);
      deleteRoom(ctx(), room.id);
      deletePart(ctx(), part.id);
      deleteContact(ctx(), contact.id);
      expect(countCommentsOf(ctx(), "room", room.id)).toBe(0);
      expect(countCommentsOf(ctx(), "part", part.id)).toBe(0);
      expect(countCommentsOf(ctx(), "contact", contact.id)).toBe(0);
    });

    it("doc page", async () => {
      const user = await createTestUser();
      const doc = await createPage(
        ctx(),
        createPageRequestSchema.parse({ title: "Handbuch" }),
        user.id,
      );
      await comment("doc_page", doc.id);
      deletePage(ctx(), doc.slug);
      expect(countCommentsOf(ctx(), "doc_page", doc.id)).toBe(0);
    });

    it("leaves other entities' comments alone", async () => {
      const a = await makeTask(ctx());
      const b = await makeTask(ctx(), { title: "Anderes" });
      await comment("task", a.id);
      await comment("task", b.id);
      deleteTask(ctx(), a.id);
      expect(countCommentsOf(ctx(), "task", b.id)).toBe(2);
    });
  });

  describe("comment counts", () => {
    it("count the comments of a documentation page", async () => {
      const { anna } = await everyone();
      const doc = await createPage(
        ctx(),
        createPageRequestSchema.parse({ title: "Handbuch" }),
        anna.id,
      );
      expect(doc.commentCount).toBe(0);
      await createComment(ctx(), viewerOf(anna), {
        entityType: "doc_page",
        entityId: doc.id,
        bodyMd: "Hallo",
      });
      expect(getPage(ctx(), doc.slug).commentCount).toBe(1);
      expect(
        listPages(ctx(), {}, { limit: 50 }).items.map((p) => p.commentCount),
      ).toEqual([1]);
    });

    it("count only comments that are not deleted, on tasks, assets and defects", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const asset = createAsset(ctx(), {
        kind: "device",
        name: "Boiler",
        showOnEmergency: false,
      });
      const defect = await createDefect(
        ctx(),
        createDefectRequestSchema.parse({ title: "Riss" }),
        null,
      );
      await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "1",
      });
      const gone = await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "2",
      });
      deleteComment(ctx(), viewerOf(anna), gone.id);
      await createComment(ctx(), viewerOf(anna), {
        entityType: "asset",
        entityId: asset.id,
        bodyMd: "1",
      });
      await createComment(ctx(), viewerOf(anna), {
        entityType: "defect",
        entityId: defect.id,
        bodyMd: "1",
      });
      const { getTask, listTasks } = await import("#lib/server/tasks/tasks.ts");
      const { getAsset, listAssets } =
        await import("#lib/server/assets/assets.ts");
      const { getDefect, listDefects } =
        await import("#lib/server/defects/defects.ts");
      expect(getTask(ctx(), task.id).commentCount).toBe(1);
      expect(listTasks(ctx(), {}, page, anna.id).items[0].commentCount).toBe(1);
      expect(getAsset(ctx(), asset.id).commentCount).toBe(1);
      expect(listAssets(ctx(), {}, page).items[0].commentCount).toBe(1);
      expect(getDefect(ctx(), defect.id).commentCount).toBe(1);
      expect(listDefects(ctx(), {}, page).items[0].commentCount).toBe(1);
    });
  });

  describe("rendered body", () => {
    const target = (taskId: string) => ({
      entityType: "task" as const,
      entityId: taskId,
    });
    const rowOf = (id: string) =>
      test.db.select().from(comments).where(eq(comments.id, id)).get()!;
    /** A comment as it was stored before the `body_html` column existed. */
    const oldRow = (taskId: string, userId: string, bodyMd: string, at = 1) =>
      test.db
        .insert(comments)
        .values({
          entityType: "task",
          entityId: taskId,
          userId,
          bodyMd,
          createdAt: new Date(at),
          updatedAt: new Date(at),
        })
        .returning({ id: comments.id })
        .get().id;

    it("renders and stores the html when a comment is created", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target(task.id),
        bodyMd: "**fett**\nund - eine Zeile\n\n- a\n- b",
      });
      expect(c.bodyHtml).toContain("<strong>fett</strong><br />und");
      expect(c.bodyHtml).toContain("<li>b</li>");
      expect(rowOf(c.id).bodyHtml).toBe(c.bodyHtml);
      expect(
        (await listComments(ctx(), viewerOf(anna), target(task.id), page))
          .items[0]!.bodyHtml,
      ).toBe(c.bodyHtml);
    });

    it("never lets raw html or a script link through", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target(task.id),
        bodyMd:
          '<script>alert(1)</script> <img src=x onerror="alert(1)"> [x](javascript:alert(1))',
      });
      expect(c.bodyHtml).not.toMatch(/<(script|img)/);
      expect(c.bodyHtml).not.toContain("href=");
      expect(c.bodyMd).toContain("<script>");
    });

    it("renders the new text again when the body is edited", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target(task.id),
        bodyMd: "alt",
      });
      const edited = await updateComment(
        ctx(at("2026-06-20", "09:00")),
        viewerOf(anna),
        c.id,
        "**neu**",
      );
      expect(edited.bodyHtml).toBe("<p><strong>neu</strong></p>\n");
      expect(rowOf(c.id).bodyHtml).toBe("<p><strong>neu</strong></p>\n");
    });

    it("renders a comment from before the column existed on read and stores it", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const id = oldRow(task.id, anna.id, "alt **fett**", 1234);
      expect(rowOf(id).bodyHtml).toBeNull();
      const { items } = await listComments(
        ctx(),
        viewerOf(anna),
        target(task.id),
        page,
      );
      expect(items[0]!.bodyHtml).toBe("<p>alt <strong>fett</strong></p>\n");
      expect(rowOf(id).bodyHtml).toBe("<p>alt <strong>fett</strong></p>\n");
      expect(rowOf(id).updatedAt).toEqual(new Date(1234));
    });

    it("renders old comments for timelines and exports as well", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const id = oldRow(task.id, anna.id, "*kursiv*");
      const [item] = await allCommentsOf(
        ctx(),
        viewerOf(anna),
        "task",
        task.id,
      );
      expect(item!.bodyHtml).toBe("<p><em>kursiv</em></p>\n");
      expect(rowOf(id).bodyHtml).toBe("<p><em>kursiv</em></p>\n");
    });

    it("renders a stored comment only once", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      oldRow(task.id, anna.id, "a");
      const spy = vi.spyOn(markdown, "renderMarkdownAsync");
      await listComments(ctx(), viewerOf(anna), target(task.id), page);
      await listComments(ctx(), viewerOf(anna), target(task.id), page);
      await allCommentsOf(ctx(), viewerOf(anna), "task", task.id);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("renders a whole page of old comments, each in its own job, and stores them all", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      for (let i = 0; i < 50; i += 1) {
        oldRow(
          task.id,
          anna.id,
          `Eintrag **${i}**\n- Punkt https://example.org/${i}`,
          i + 1,
        );
      }
      const { items } = await listComments(
        ctx(),
        viewerOf(anna),
        target(task.id),
        { limit: 50 },
      );
      expect(items).toHaveLength(50);
      expect(items[49]!.bodyHtml).toContain("<strong>49</strong>");
      expect(items[49]!.bodyHtml).toContain('href="https://example.org/49"');
      expect(
        test.db
          .select()
          .from(comments)
          .all()
          .every((row) => row.bodyHtml !== null),
      ).toBe(true);
    });

    it("has no html for a deleted comment, new or old, and renders nothing for it", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target(task.id),
        bodyMd: "geheim **text**",
      });
      deleteComment(ctx(), viewerOf(anna), c.id);
      expect(rowOf(c.id)).toMatchObject({ bodyMd: "", bodyHtml: "" });
      const olderDeleted = oldRow(task.id, anna.id, "", 5);
      test.db
        .update(comments)
        .set({ deletedAt: new Date(6) })
        .where(eq(comments.id, olderDeleted))
        .run();
      const spy = vi.spyOn(markdown, "renderMarkdownAsync");
      const { items } = await listComments(
        ctx(),
        viewerOf(anna),
        target(task.id),
        page,
      );
      expect(items.map((i) => [i.deleted, i.bodyMd, i.bodyHtml])).toEqual([
        [true, "", ""],
        [true, "", ""],
      ]);
      expect(spy).not.toHaveBeenCalled();
    });

    it("never shows the text of a deleted comment through a stale html cache", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target(task.id),
        bodyMd: "geheim",
      });
      test.db
        .update(comments)
        .set({ deletedAt: new Date(), bodyMd: "", bodyHtml: "<p>geheim</p>" })
        .where(eq(comments.id, c.id))
        .run();
      const { items } = await listComments(
        ctx(),
        viewerOf(anna),
        target(task.id),
        page,
      );
      expect(items[0]).toMatchObject({ deleted: true, bodyHtml: "" });
    });

    describe("when a text cannot be rendered", () => {
      beforeEach(() => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
      });

      const tooComplex = () =>
        vi
          .spyOn(markdown, "renderMarkdownAsync")
          .mockRejectedValue(new markdown.MarkdownError("too_complex"));

      it("shows escaped plain text with its line breaks and stores that for good", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        const id = oldRow(
          task.id,
          anna.id,
          'Zeile <b>eins</b>\nZeile "zwei" & **drei**\n\n<script>alert(1)</script>',
        );
        const spy = tooComplex();
        const first = await listComments(
          ctx(),
          viewerOf(anna),
          target(task.id),
          page,
        );
        expect(first.items[0]!.bodyHtml).toBe(
          "<p>Zeile &lt;b&gt;eins&lt;/b&gt;<br />Zeile &quot;zwei&quot; &amp; **drei**</p>\n" +
            "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n",
        );
        expect(rowOf(id).bodyHtml).toBe(first.items[0]!.bodyHtml);
        await listComments(ctx(), viewerOf(anna), target(task.id), page);
        expect(spy).toHaveBeenCalledTimes(1);
        // The log says what happened, not what was written.
        expect(vi.mocked(console.warn).mock.calls).toEqual([
          [
            JSON.stringify({
              event: "comments.render_fallback",
              code: "too_complex",
            }),
          ],
        ]);
      });

      it("still saves a new comment and an edit, with the plain text as html", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        const c = await createComment(ctx(), viewerOf(anna), {
          ...target(task.id),
          bodyMd: "a\nb",
        });
        tooComplex();
        const created = await createComment(ctx(), viewerOf(anna), {
          ...target(task.id),
          bodyMd: "<i>x</i>\ny",
        });
        expect(created.bodyHtml).toBe("<p>&lt;i&gt;x&lt;/i&gt;<br />y</p>\n");
        expect(rowOf(created.id).bodyHtml).toBe(created.bodyHtml);
        const edited = await updateComment(
          ctx(),
          viewerOf(anna),
          c.id,
          "z & z",
        );
        expect(edited.bodyHtml).toBe("<p>z &amp; z</p>\n");
        expect(rowOf(c.id)).toMatchObject({
          bodyMd: "z & z",
          bodyHtml: "<p>z &amp; z</p>\n",
        });
      });

      it("does not store a stand-in while the renderer is unavailable, and renders on the next read", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        const id = oldRow(task.id, anna.id, "**fett**\nzwei");
        const spy = vi
          .spyOn(markdown, "renderMarkdownAsync")
          .mockRejectedValueOnce(new markdown.MarkdownError("unavailable"));
        const first = await listComments(
          ctx(),
          viewerOf(anna),
          target(task.id),
          page,
        );
        expect(first.items[0]!.bodyHtml).toBe("<p>**fett**<br />zwei</p>\n");
        expect(rowOf(id).bodyHtml).toBeNull();
        const second = await listComments(
          ctx(),
          viewerOf(anna),
          target(task.id),
          page,
        );
        expect(second.items[0]!.bodyHtml).toBe(
          "<p><strong>fett</strong><br />zwei</p>\n",
        );
        expect(rowOf(id).bodyHtml).toBe(second.items[0]!.bodyHtml);
        expect(spy).toHaveBeenCalledTimes(2);
      });

      it("a new comment is saved without html when the renderer is unavailable", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        vi.spyOn(markdown, "renderMarkdownAsync").mockRejectedValueOnce(
          new markdown.MarkdownError("unavailable"),
        );
        const c = await createComment(ctx(), viewerOf(anna), {
          ...target(task.id),
          bodyMd: "x <y>",
        });
        expect(c.bodyHtml).toBe("<p>x &lt;y&gt;</p>\n");
        expect(rowOf(c.id).bodyHtml).toBeNull();
      });

      it("an unexpected error in the renderer is logged and answered with plain text too", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        const id = oldRow(task.id, anna.id, "a <b>");
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(markdown, "renderMarkdownAsync").mockRejectedValueOnce(
          new TypeError("boom"),
        );
        const { items } = await listComments(
          ctx(),
          viewerOf(anna),
          target(task.id),
          page,
        );
        expect(items[0]!.bodyHtml).toBe("<p>a &lt;b&gt;</p>\n");
        expect(rowOf(id).bodyHtml).toBeNull();
        expect(warn).toHaveBeenCalledOnce();
        expect(String(warn.mock.calls[0]![0])).toContain(
          "comments.render_fallback",
        );
        expect(String(warn.mock.calls[0]![0])).not.toContain("a <b>");
      });
    });

    describe("while something else changes the comment", () => {
      it("does not overwrite a body edited while the old row was being rendered", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        const id = oldRow(task.id, anna.id, "alt");
        const original = markdown.renderMarkdownAsync;
        vi.spyOn(markdown, "renderMarkdownAsync").mockImplementationOnce(
          async (md, options) => {
            test.db
              .update(comments)
              .set({ bodyMd: "neu", bodyHtml: "<p>neu</p>\n" })
              .where(eq(comments.id, id))
              .run();
            return original(md, options);
          },
        );
        await listComments(ctx(), viewerOf(anna), target(task.id), page);
        expect(rowOf(id)).toMatchObject({
          bodyMd: "neu",
          bodyHtml: "<p>neu</p>\n",
        });
      });

      it("does not bring a comment back that was deleted while it was being rendered", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        const c = await createComment(ctx(), viewerOf(anna), {
          ...target(task.id),
          bodyMd: "alt",
        });
        const original = markdown.renderMarkdownAsync;
        vi.spyOn(markdown, "renderMarkdownAsync").mockImplementationOnce(
          async (md, options) => {
            deleteComment(ctx(), viewerOf(anna), c.id);
            return original(md, options);
          },
        );
        await expect(
          updateComment(ctx(), viewerOf(anna), c.id, "neu"),
        ).rejects.toThrow(/deleted/);
        expect(rowOf(c.id)).toMatchObject({ bodyMd: "", bodyHtml: "" });
      });

      it("creates nothing when the entity was deleted while the text was rendered", async () => {
        const { anna } = await everyone();
        const task = await makeTask(ctx());
        const original = markdown.renderMarkdownAsync;
        vi.spyOn(markdown, "renderMarkdownAsync").mockImplementationOnce(
          async (md, options) => {
            deleteTask(ctx(), task.id);
            return original(md, options);
          },
        );
        await expect(
          createComment(ctx(), viewerOf(anna), {
            ...target(task.id),
            bodyMd: "x",
          }),
        ).rejects.toThrow(/not found/i);
        expect(test.db.select().from(comments).all()).toEqual([]);
      });
    });

    it("an unknown entity is still a 404 and an edit by someone else still a 403, before anything is rendered", async () => {
      const { anna, ben } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target(task.id),
        bodyMd: "x",
      });
      const spy = vi.spyOn(markdown, "renderMarkdownAsync");
      await expect(
        createComment(ctx(), viewerOf(anna), {
          entityType: "task",
          entityId: "nope",
          bodyMd: "x",
        }),
      ).rejects.toThrow(/not found/i);
      await expect(
        updateComment(ctx(), viewerOf(ben), c.id, "y"),
      ).rejects.toThrow(/author/);
      await expect(
        updateComment(ctx(), viewerOf(anna), "nope", "y"),
      ).rejects.toThrow(/not found/i);
      expect(spy).not.toHaveBeenCalled();
    });

    it("links [[page]] to the documentation page", async () => {
      const { anna } = await everyone();
      const task = await makeTask(ctx());
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target(task.id),
        bodyMd: "siehe [[Heizung entlüften]]",
      });
      expect(c.bodyHtml).toContain(
        '<a href="/docs/heizung-entlueften">Heizung entlüften</a>',
      );
    });
  });

  describe("notifications", () => {
    const rows = () => test.db.select().from(notifications).all();

    it("tell everyone but the author about a comment on an asset", async () => {
      const { anna, ben, root } = await everyone();
      const asset = createAsset(ctx(), {
        kind: "device",
        name: "Boiler",
        showOnEmergency: false,
      });
      const c = await createComment(ctx(), viewerOf(anna), {
        entityType: "asset",
        entityId: asset.id,
        bodyMd: "Hallo",
      });
      expect(
        rows()
          .map((r) => r.userId)
          .sort(),
      ).toEqual([ben.id, root.id].sort());
      expect(rows()[0]).toMatchObject({
        kind: "comment",
        titleKey: "notification_comment",
        paramsJson: { author: "Anna", title: "Boiler" },
        url: `/assets/${asset.id}`,
        taskId: null,
        readAt: null,
        dedupeKey: expect.stringContaining(`comment:${c.id}:`),
      });
    });

    it("send a comment on a documentation page to its docs route", async () => {
      const { anna, ben } = await everyone();
      const doc = await createPage(
        ctx(),
        createPageRequestSchema.parse({ title: "Heizung entlüften" }),
        anna.id,
      );
      await createComment(ctx(), viewerOf(anna), {
        entityType: "doc_page",
        entityId: doc.id,
        bodyMd: "Danke",
      });
      expect(rows().find((r) => r.userId === ben.id)).toMatchObject({
        url: `/docs/${doc.slug}`,
        paramsJson: { author: "Anna", title: "Heizung entlüften" },
      });
    });

    it("go to the fixed assignee of a task only", async () => {
      const { anna, ben } = await everyone();
      const task = await createTask(
        ctx(),
        taskInput({
          title: "Filter",
          assignMode: "fixed",
          assigneeUserId: ben.id,
        }),
        null,
      );
      await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "x",
      });
      expect(rows().map((r) => r.userId)).toEqual([ben.id]);
      expect(rows()[0]).toMatchObject({
        taskId: task.id,
        url: `/tasks/${task.id}`,
        paramsJson: { author: "Anna", title: "Filter" },
      });
    });

    it("go to every fixed assignee of a task that several share, except the author", async () => {
      const { anna, ben, root } = await everyone();
      const task = await createTask(
        ctx(),
        taskInput({
          assignMode: "fixed",
          assigneeUserIds: [anna.id, ben.id],
        }),
        null,
      );
      await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "x",
      });
      expect(rows().map((r) => r.userId)).toEqual([ben.id]);
      await createComment(ctx(), viewerOf(root), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "y",
      });
      expect(
        rows()
          .map((r) => r.userId)
          .sort(),
      ).toEqual([anna.id, ben.id, ben.id].sort());
    });

    it("go to the rotation members of a task except the author", async () => {
      const { anna, ben, root } = await everyone();
      const task = await createTask(
        ctx(),
        taskInput({ assignMode: "rotate", rotationOrder: [anna.id, ben.id] }),
        null,
      );
      await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "x",
      });
      expect(rows().map((r) => r.userId)).toEqual([ben.id]);
      expect(rows().some((r) => r.userId === root.id)).toBe(false);
    });

    it("go to everyone else for an unassigned task", async () => {
      const { anna, ben, root } = await everyone();
      const task = await makeTask(ctx());
      await createComment(ctx(), viewerOf(ben), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "x",
      });
      expect(
        rows()
          .map((r) => r.userId)
          .sort(),
      ).toEqual([anna.id, root.id].sort());
    });

    it("are not sent when the author is the only one involved", async () => {
      const { anna } = await everyone();
      const task = await createTask(
        ctx(),
        taskInput({ assignMode: "fixed", assigneeUserId: anna.id }),
        null,
      );
      await createComment(ctx(), viewerOf(anna), {
        entityType: "task",
        entityId: task.id,
        bodyMd: "x",
      });
      expect(rows()).toEqual([]);
    });

    it("go to everyone else for a defect, with its number in the title", async () => {
      const { anna, ben, root } = await everyone();
      const defect = await createDefect(
        ctx(),
        createDefectRequestSchema.parse({ title: "Riss in der Wand" }),
        null,
      );
      await createComment(ctx(), viewerOf(root), {
        entityType: "defect",
        entityId: defect.id,
        bodyMd: "x",
      });
      expect(
        rows()
          .map((r) => r.userId)
          .sort(),
      ).toEqual([anna.id, ben.id].sort());
      expect(rows()[0]).toMatchObject({
        url: `/defects/${defect.id}`,
        paramsJson: { author: "Root", title: "#1 Riss in der Wand" },
      });
    });

    it("every comment notifies on its own; edits and deletes stay silent", async () => {
      const { anna } = await everyone();
      const asset = createAsset(ctx(), {
        kind: "device",
        name: "Boiler",
        showOnEmergency: false,
      });
      const target = { entityType: "asset" as const, entityId: asset.id };
      const c = await createComment(ctx(), viewerOf(anna), {
        ...target,
        bodyMd: "1",
      });
      await createComment(ctx(), viewerOf(anna), { ...target, bodyMd: "2" });
      expect(rows()).toHaveLength(4);
      await updateComment(ctx(), viewerOf(anna), c.id, "1b");
      deleteComment(ctx(), viewerOf(anna), c.id);
      expect(rows()).toHaveLength(4);
    });

    it("hand each notification to the outward channels", async () => {
      const { anna, ben } = await everyone();
      const seen: [DeliverableNotification, string[]][] = [];
      const off = registerNotificationChannel({
        name: "test",
        deliver: (n, recipient) => {
          seen.push([n, [recipient.id]]);
          return [];
        },
      });
      const asset = createAsset(ctx(), {
        kind: "device",
        name: "Boiler",
        showOnEmergency: false,
      });
      await createComment(ctx(), viewerOf(anna), {
        entityType: "asset",
        entityId: asset.id,
        bodyMd: "x",
      });
      off();
      expect(
        seen.some(([n, ids]) => n.kind === "comment" && ids[0] === ben.id),
      ).toBe(true);
    });

    it("do not hide the comment from a thread when nobody else exists", async () => {
      const only = await createTestUser();
      const asset = createAsset(ctx(), {
        kind: "device",
        name: "Boiler",
        showOnEmergency: false,
      });
      await createComment(ctx(), viewerOf(only), {
        entityType: "asset",
        entityId: asset.id,
        bodyMd: "x",
      });
      expect(rows()).toEqual([]);
    });
  });
});
