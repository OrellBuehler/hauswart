import { VEHICLE_MODEL_PARTS, type VehicleModelPart } from "#lib/api/enums.ts";
import {
  emptyVehicleModelParts,
  type VehicleModelParts,
} from "#lib/api/schemas/vehicle-models.ts";
import type { GaragePart } from "#lib/garage/parts.ts";

/*
 * The part map of a 3D model: which named nodes of the file belong to the wheels, engine, energy, body and
 * accessories. Pure functions over `VehicleModelParts` (the shape of `PATCH /assets/{id}/vehicle/model`), so the
 * dialog that edits it and the page that reads it share one set of rules. Nothing here mutates its arguments.
 */

export { VEHICLE_MODEL_PARTS };
export type { VehicleModelPart, VehicleModelParts };

/** The part of the model each row of the part menu shows; the overview shows none. */
export const MODEL_PART_OF_MENU: Record<GaragePart, VehicleModelPart | null> = {
  overview: null,
  tires: "wheels",
  service: "engine",
  energy: "energy",
  papers: "body",
  accessories: "accessories",
};

/** The menu rows a model part belongs to (the inverse of `MODEL_PART_OF_MENU`). */
export function menuPartOf(part: VehicleModelPart): GaragePart {
  for (const [menu, model] of Object.entries(MODEL_PART_OF_MENU)) {
    if (model === part) return menu as GaragePart;
  }
  throw new Error(`model part without a menu row: ${part}`);
}

/** The part of the model a menu row stands for; null for the overview. */
export function modelPartFor(part: GaragePart): VehicleModelPart | null {
  return MODEL_PART_OF_MENU[part];
}

/** Whether the map names a node for the part of this menu row (the overview never does). */
export function menuPartHasNodes(
  parts: VehicleModelParts | null | undefined,
  part: GaragePart,
): boolean {
  const model = modelPartFor(part);
  return !!parts && model !== null && parts[model].length > 0;
}

/** The menu rows whose part has nodes, in the menu's order. */
export function menuPartsWithNodes(
  parts: VehicleModelParts | null | undefined,
): GaragePart[] {
  return (Object.keys(MODEL_PART_OF_MENU) as GaragePart[]).filter((part) =>
    menuPartHasNodes(parts, part),
  );
}

/** The part a node is assigned to, or null. */
export function partOfNode(
  parts: VehicleModelParts,
  node: string,
): VehicleModelPart | null {
  return VEHICLE_MODEL_PARTS.find((part) => parts[part].includes(node)) ?? null;
}

/** The same map with the node assigned to the part (null: to none), taken out of whichever part had it. */
export function assignNode(
  parts: VehicleModelParts,
  node: string,
  part: VehicleModelPart | null,
): VehicleModelParts {
  const next = emptyVehicleModelParts();
  for (const key of VEHICLE_MODEL_PARTS) {
    next[key] = parts[key].filter((name) => name !== node);
  }
  if (part !== null) next[part].push(node);
  return next;
}

/** The map without the names that are no node of the model, and without a name a second time (the first part keeps it). */
export function sanitizeParts(
  parts: VehicleModelParts | null | undefined,
  nodes: readonly string[],
): VehicleModelParts {
  const known = new Set(nodes);
  const seen = new Set<string>();
  const next = emptyVehicleModelParts();
  for (const part of VEHICLE_MODEL_PARTS) {
    for (const name of parts?.[part] ?? []) {
      if (!known.has(name) || seen.has(name)) continue;
      seen.add(name);
      next[part].push(name);
    }
  }
  return next;
}

/** How many nodes each part has. */
export function partCounts(
  parts: VehicleModelParts,
): Record<VehicleModelPart, number> {
  return Object.fromEntries(
    VEHICLE_MODEL_PARTS.map((part) => [part, parts[part].length]),
  ) as Record<VehicleModelPart, number>;
}

/** How many nodes the map assigns in all. */
export function assignedCount(parts: VehicleModelParts): number {
  return VEHICLE_MODEL_PARTS.reduce((sum, part) => sum + parts[part].length, 0);
}

/** Whether two maps hold the same nodes in every part (the order inside a part does not matter). */
export function samePartMap(
  a: VehicleModelParts,
  b: VehicleModelParts,
): boolean {
  return VEHICLE_MODEL_PARTS.every((part) => {
    if (a[part].length !== b[part].length) return false;
    const other = new Set(b[part]);
    return a[part].every((name) => other.has(name));
  });
}

/**
 * What a node's name says about its part. Rules run in this order and the first that matches wins, so a node is in at
 * most one part: the specific words first (a roof rack is no body), the general ones last (a fuel door is the tank's).
 * A name is split into words at separators, digits and the humps of camel case (`RearWheelLeft`, `Wheel_FL.001`), and
 * a keyword has to be a whole word (with an optional plural ending), so `wheelbase`, `radiator` or `trim` do not match.
 * `endings` are German words that are written together with what comes before (`Motorhaube`, `Dieseltank`, `Alufelge`):
 * they may end a longer word. `not` names what rules the part out (`Steering Wheel` is no wheel of the car).
 */
const GUESS_RULES: readonly {
  part: VehicleModelPart;
  words: string;
  endings: string;
  not?: string;
}[] = [
  {
    part: "accessories",
    words: "roof ?box|dach ?box|dach ?(?:träger|traeger)|rack|carrier|hitch",
    endings: "träger|traeger|kupplung",
  },
  {
    part: "wheels",
    words: "wheel|tire|tyre|rim|rad|reifen|felge",
    endings: "reifen|felge|(?:vorder|hinter|ersatz|reserve)rad",
    not: "steering",
  },
  {
    part: "energy",
    words: "tank|fuel|battery|akku|batterie|charg(?:e|ing|er)|lade",
    endings: "tank|batterie|akku",
  },
  {
    part: "engine",
    words: "engine|motor|hood|bonnet|haube",
    endings: "haube|motor",
  },
  {
    part: "body",
    words: "body|karosserie|chassis|door|tür|tuer",
    endings: "karosserie|tür|tuer",
  },
];

const PLURAL = "(?:s|es|n|en)?";

const GUESS_PATTERNS = GUESS_RULES.map(({ part, words, endings, not }) => ({
  part,
  pattern: new RegExp(
    `(?:^| )(?:${words}|\\p{L}*(?:${endings}))${PLURAL}(?= |$)`,
    "u",
  ),
  not: not ? new RegExp(`(?:^| )(?:${not})(?= |$)`, "u") : null,
}));

/** The words of a node name, lower case, joined by single spaces. */
function words(name: string): string {
  return name
    .replace(/(\p{Ll}|\p{Nd})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/[^\p{L}]+/gu, " ")
    .trim()
    .toLowerCase();
}

/** The part a node's name suggests, or null when it suggests none. */
export function guessPart(name: string): VehicleModelPart | null {
  const text = words(name);
  if (!text) return null;
  const rule = GUESS_PATTERNS.find(
    ({ pattern, not }) => pattern.test(text) && !not?.test(text),
  );
  return rule?.part ?? null;
}

/** A part map from the names alone (`guessPart` for each node, in the order given). */
export function guessParts(nodes: readonly string[]): VehicleModelParts {
  const parts = emptyVehicleModelParts();
  for (const node of nodes) {
    const part = guessPart(node);
    if (part !== null) parts[part].push(node);
  }
  return parts;
}

/** The map with the guess added for every node that has no part yet; what is assigned stays where it is. */
export function applyGuess(
  parts: VehicleModelParts,
  nodes: readonly string[],
): VehicleModelParts {
  const next = sanitizeParts(parts, nodes);
  for (const node of nodes) {
    if (partOfNode(next, node) !== null) continue;
    const part = guessPart(node);
    if (part !== null) next[part].push(node);
  }
  return next;
}

/** The nodes no part has, in the model's order. */
export function unassignedNodes(
  parts: VehicleModelParts,
  nodes: readonly string[],
): string[] {
  const assigned = new Set(VEHICLE_MODEL_PARTS.flatMap((part) => parts[part]));
  return nodes.filter((node) => !assigned.has(node));
}
