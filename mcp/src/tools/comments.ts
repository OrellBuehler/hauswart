import { z } from "zod";
import { COMMENT_ENTITY_TYPES } from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { Comment } from "../../../src/lib/api/schemas/comments";
import { moreHint, plural } from "../format";
import { defineTool } from "../tool";
import { int } from "../input";

const target = {
  entityType: z
    .enum(COMMENT_ENTITY_TYPES)
    .describe(
      "What the comment is on: task, defect, asset, room, part, contact, service_log, asset_hint, doc_page, cost, insurance_policy or appointment",
    ),
  entityId: z
    .string()
    .describe("Its id (for a doc_page the `id` from get_page, not the slug)"),
};

const commentRow = (c: Comment) => ({
  id: c.id,
  by: c.author?.displayName,
  at: c.createdAt,
  text: c.deleted ? null : c.bodyMd,
  edited: c.editedAt ? true : null,
  deleted: c.deleted ? true : null,
});

export const listComments = defineTool({
  name: "list_comments",
  title: "List comments",
  description:
    "The comment thread of one task, defect, asset, room, part, contact, service log entry, care hint, documentation page, cost entry or insurance policy, oldest first. `text` is the comment's Markdown source. The `commentCount` on those records tells which have one.",
  mode: "read",
  input: {
    ...target,
    limit: int.default(50),
    cursor: z.string().optional(),
  },
  async handler(args, ctx) {
    const page = await ctx.api.call(endpoints.commentsList, { query: args });
    return {
      summary: `${plural(page.items.length, "comment")}.${moreHint(page.nextCursor)}`,
      data: {
        comments: page.items.map(commentRow),
        nextCursor: page.nextCursor,
      },
    };
  },
});

export const addComment = defineTool({
  name: "add_comment",
  title: "Add a comment",
  description:
    "Writes a comment on a task, defect, asset, room, part, contact, service log entry, care hint, documentation page, cost entry, insurance policy or appointment, as the token's user. `bodyMd` is Markdown (at most 10 000 characters) and the app shows it rendered: **bold**, lists and links work, a single line break stays one, raw HTML is shown as text. The other involved household members get a notification, so comment only when it is worth their attention.",
  mode: "create",
  input: {
    ...target,
    bodyMd: z.string().trim(),
  },
  async handler(args, ctx) {
    const comment = await ctx.api.call(endpoints.commentsCreate, {
      body: args,
    });
    return {
      summary: `Commented on the ${args.entityType.replace("_", " ")}.`,
      data: commentRow(comment),
    };
  },
});

export const commentTools = [listComments, addComment];
