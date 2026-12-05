import { z } from "zod";
import { COST_TAG_COLORS } from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import { changes, need } from "../changes";
import { plural } from "../format";
import { text } from "../input";
import { defineTool } from "../tool";

export const listCostTags = defineTool({
  name: "list_cost_tags",
  title: "List cost tags",
  description:
    "The tags cost entries can carry (for example a holiday, a tax return, a gift), by name, each with its colour key and the number of entries that carry it. Use a name or id as the tag of create_cost, list_costs and cost_summary. An unknown name is an error, not a new tag: save_cost_tag creates one.",
  mode: "read",
  input: {},
  async handler(_args, ctx) {
    const { items } = await ctx.api.call(endpoints.costTagsList);
    return {
      summary: `${plural(items.length, "cost tag")}.`,
      data: {
        tags: items.map((t) => ({
          id: t.id,
          name: t.name,
          color: t.color,
          entries: t.entryCount,
        })),
      },
    };
  },
});

export const saveCostTag = defineTool({
  name: "save_cost_tag",
  title: "Create or change a cost tag",
  description:
    "Without tag creates a cost tag (name required); with tag (name or id) renames or recolours it.",
  mode: "create",
  scopes: ["costs:write"],
  input: {
    tag: text,
    name: text,
    color: z.enum(COST_TAG_COLORS).optional(),
  },
  async handler({ tag, name, color }, ctx) {
    const saved = tag
      ? await ctx.api.call(endpoints.costTagsUpdate, {
          params: { id: (await ctx.resolveTag(tag)).id },
          body: changes({ name, color }),
        })
      : await ctx.api.call(endpoints.costTagsCreate, {
          body: { name: need(name, "name", "a cost tag"), color },
        });
    return {
      summary: `${tag ? "Saved" : "Created"} the cost tag "${saved.name}".`,
      data: { id: saved.id, name: saved.name, color: saved.color },
    };
  },
});

export const costTagTools = [listCostTags, saveCostTag];
