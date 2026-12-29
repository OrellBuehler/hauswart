import type { Component } from "svelte";
import ArchiveIcon from "@lucide/svelte/icons/archive";
import ArchiveRestoreIcon from "@lucide/svelte/icons/archive-restore";
import PencilIcon from "@lucide/svelte/icons/pencil";
import PlusIcon from "@lucide/svelte/icons/plus";
import Trash2Icon from "@lucide/svelte/icons/trash-2";
import Undo2Icon from "@lucide/svelte/icons/undo-2";
import type {
  ActivityAction,
  ActivityArea,
  ActivitySource,
} from "#lib/api/enums.ts";
import type { ActivityEntry } from "#lib/api/schemas/activity.ts";
import { m } from "#lib/paraglide/messages.js";

const messages = m as unknown as Record<string, (() => string) | undefined>;

/** A message by a name put together from what the server sent; a newer server may send what this page has no word for. */
export function named(key: string, otherwise: string): string {
  return (messages[key] ?? messages[otherwise]!)();
}

export const areaLabels: Record<ActivityArea, () => string> = {
  tasks: () => m.nav_tasks(),
  appointments: () => m.nav_appointments(),
  assets: () => m.nav_inventory(),
  vehicles: () => m.nav_garage(),
  rooms: () => m.nav_rooms(),
  docs: () => m.nav_docs(),
  defects: () => m.nav_defects(),
  parts: () => m.nav_parts(),
  contacts: () => m.nav_contacts(),
  costs: () => m.nav_costs(),
  insurance: () => m.nav_insurance(),
  household: () => m.activity_type_household(),
};

export const actionLabels: Record<ActivityAction, () => string> = {
  created: () => m.activity_action_created(),
  updated: () => m.activity_action_updated(),
  archived: () => m.activity_action_archived(),
  restored: () => m.activity_action_restored(),
  undone: () => m.activity_action_undone(),
  deleted: () => m.activity_action_deleted(),
};

export const actionIcons: Record<ActivityAction, Component> = {
  created: PlusIcon,
  updated: PencilIcon,
  archived: ArchiveIcon,
  restored: ArchiveRestoreIcon,
  undone: Undo2Icon,
  deleted: Trash2Icon,
};

export const sourceLabels: Record<ActivitySource, () => string> = {
  web: () => m.activity_source_web(),
  app: () => m.activity_source_app(),
  assistant: () => m.activity_source_assistant(),
  api: () => m.activity_source_api(),
  ha: () => m.activity_source_ha(),
  notification: () => m.activity_source_notification(),
  automation: () => m.activity_source_automation(),
};

const did: Record<ActivityAction, (input: { what: string }) => string> = {
  created: m.activity_did_created,
  updated: m.activity_did_updated,
  archived: m.activity_did_archived,
  restored: m.activity_did_restored,
  undone: m.activity_did_undone,
  deleted: m.activity_did_deleted,
};

/** "Gerät geändert", "Aufgabe erledigt". */
export function whatHappened(
  entry: Pick<ActivityEntry, "action" | "entityType" | "changes">,
): string {
  if (entry.action === "created") {
    if (entry.entityType === "part_movement") return m.activity_did_stock();
    if (entry.entityType === "task_completion") {
      const kind = entry.changes.find((c) => c.field === "kind");
      return kind?.after[0]?.value === "skipped"
        ? m.activity_did_skipped()
        : m.activity_did_completed();
    }
  }
  return did[entry.action]({
    what: named(`activity_type_${entry.entityType}`, "activity_type_other"),
  });
}

/** Who did it and, unless it was in the browser, by which way: "Anna · Assistent «Laptop»". */
export function whoDidIt(
  entry: Pick<ActivityEntry, "actor" | "source" | "tokenName">,
): string {
  const who = entry.actor
    ? entry.actor.displayName
    : entry.source === "automation"
      ? m.activity_by_nobody()
      : m.activity_by_unknown();
  if (entry.source === "web") return who;
  const source = sourceLabels[entry.source]();
  return `${who} · ${entry.tokenName ? m.activity_source_named({ source, name: entry.tokenName }) : source}`;
}
