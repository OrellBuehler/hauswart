import { COST_CUSTOM_SPLIT_BY } from "#lib/api/enums.ts";
import { MAX_COST_MINOR, SHARE_BPS_TOTAL } from "#lib/api/schemas/costs.ts";
import { formatPercent } from "#lib/format.ts";
import { allocate, compareIds, minor } from "#lib/money.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  amountInput,
  amountUnreadable,
  exponentOf,
  magnitudeOf,
  moneyText,
  readAmount,
  readAmounts,
  trimAmount,
  type PersonAmount,
} from "./amount-text";
import {
  equalShares,
  parseShares,
  sharePreview,
  sharesToInputs,
  validateShares,
  type CostShareItem,
} from "./shares";

/*
 * The custom split typed in percent or as each person's amount: the same rules as the apps' CustomSplit.kt
 * (mobile/shared/.../feature/costsplit), with the same cases in the tests. A third way, parts ("2 : 1"), is a shortcut of
 * the web form: it is worked out into amounts and sent as `shareAmounts`, so the server stores nothing but percent or
 * amount (`CostCustomSplitBy`).
 */

/** The ways a custom split is typed: the two the server stores, and parts, which are turned into amounts. */
export const SPLIT_WAYS = [...COST_CUSTOM_SPLIT_BY, "parts"] as const;
export type SplitBy = (typeof SPLIT_WAYS)[number];

/** One person's exact part: a positive magnitude in minor units, also for a refund. */
export type ShareAmountItem = PersonAmount;

/** The most parts one person can take; far more than any real split needs, and small enough for exact arithmetic. */
export const MAX_PARTS = 1_000_000;

/**
 * What the person typed for a custom split. Both ways keep their own texts. `typedIn` is the way the person last typed
 * into ("" while nothing was typed): its values are theirs and stay as they are; the other way follows them wherever that
 * books exactly the same parts. Amounts nobody typed are worked out again from the percentages, so they follow a change
 * of the amount.
 */
export type CustomSplitInputs = {
  splitBy: SplitBy;
  /** Percent as typed per user id. */
  percents: Record<string, string>;
  /** Amounts as typed per user id (magnitudes). */
  amounts: Record<string, string>;
  /** Parts as typed per user id: whole numbers, blank or 0 bears nothing. */
  parts?: Record<string, string>;
  typedIn: SplitBy | "";
};

/** What the rules need besides the texts: the entry's signed amount as typed (undefined while unreadable), the people, the currency. */
export type SplitContext = {
  amountMinor: number | undefined;
  userIds: readonly string[];
  currency: string;
};

export type SplitStatus = { tone: "ok" | "bad"; text: string };

const isSplitBy = (value: string): value is SplitBy =>
  (SPLIT_WAYS as readonly string[]).includes(value);

export type CheckedAmounts = {
  items: ShareAmountItem[];
  totalMinor: number;
  /** The absolute amount the parts must add up to; undefined while the amount is not known. */
  targetMinor: number | undefined;
  /** A text is not an amount, is negative or too large. */
  invalid: boolean;
  error: string | undefined;
};

/** Reads the amount texts of the given people, in that order. Blank and 0 mean "bears nothing". */
export function checkShareAmounts(
  amounts: Record<string, string>,
  userIds: readonly string[],
  amountMinor: number | undefined,
  currency: string,
): CheckedAmounts {
  const read = readAmounts(amounts, userIds, currency);
  const { items, totalMinor } = read;
  const targetMinor = magnitudeOf(amountMinor);
  let error: string | undefined;
  if (read.invalid) {
    error = m.cost_amount_invalid({ decimals: exponentOf(currency) });
  } else if (read.negative) {
    error = m.cost_share_amounts_negative();
  } else if (read.tooLarge) {
    error = m.cost_amount_too_large({
      max: moneyText(MAX_COST_MINOR, currency),
    });
  } else if (items.length === 0) {
    error = m.cost_shares_empty();
  } else if (targetMinor !== undefined && totalMinor !== targetMinor) {
    error = m.cost_share_amounts_sum({
      total: moneyText(totalMinor, currency),
      amount: moneyText(targetMinor, currency),
    });
  }
  return {
    items,
    totalMinor,
    targetMinor,
    invalid: read.invalid || read.negative || read.tooLarge,
    error,
  };
}

/** "Summe: CHF 100.00", "Es fehlen noch CHF 25.00", "CHF 0.01 zu viel"; nothing while the amount is not known. */
export function shareAmountsStatus(
  checked: CheckedAmounts,
  currency: string,
): SplitStatus | undefined {
  const target = checked.targetMinor;
  if (checked.invalid) return { tone: "bad", text: checked.error ?? "" };
  if (target === undefined) return undefined;
  if (checked.items.length === 0) {
    return { tone: "bad", text: checked.error ?? "" };
  }
  if (checked.totalMinor < target) {
    return {
      tone: "bad",
      text: m.cost_share_amounts_missing({
        amount: moneyText(target - checked.totalMinor, currency),
      }),
    };
  }
  if (checked.totalMinor > target) {
    return {
      tone: "bad",
      text: m.cost_share_amounts_over({
        amount: moneyText(checked.totalMinor - target, currency),
      }),
    };
  }
  return {
    tone: "ok",
    text: m.cost_share_amounts_total_ok({
      amount: moneyText(target, currency),
    }),
  };
}

/**
 * "Summe: 100 %", "Es fehlen noch 20 %", "5 % zu viel", or what is wrong with the texts, as the app words it
 * (`sharesStatusText`): what is missing or too much comes first, also beside an unreadable text.
 */
export function percentStatus(
  percents: Record<string, string>,
  userIds: readonly string[],
): SplitStatus {
  const parsed = parseShares(percents, userIds);
  const { error } = validateShares(percents, userIds);
  const total = parsed.totalBps;
  if (error && parsed.items.length > 0 && total < SHARE_BPS_TOTAL) {
    return {
      tone: "bad",
      text: m.cost_shares_missing({
        percent: formatPercent(SHARE_BPS_TOTAL - total),
      }),
    };
  }
  if (error && total > SHARE_BPS_TOTAL) {
    return {
      tone: "bad",
      text: m.cost_shares_over({
        percent: formatPercent(total - SHARE_BPS_TOTAL),
      }),
    };
  }
  if (error) return { tone: "bad", text: error };
  return { tone: "ok", text: m.cost_shares_total_ok() };
}

/**
 * The basis points the server stores next to exact parts, as `sharesFromAmounts` in `src/lib/server/costs/split.ts`
 * derives them (the test compares the two): people in id order; round by round the 10000 points less one per reserved
 * person are split among the others by their amounts (largest remainder), and whoever got 0 is reserved and gets exactly
 * 1, until nobody gets 0.
 */
export function sharesFromAmounts(
  items: readonly ShareAmountItem[],
): CostShareItem[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => compareIds(a.userId, b.userId));
  const reserved = sorted.map(() => false);
  for (;;) {
    const open = sorted.flatMap((_, i) => (reserved[i] ? [] : [i]));
    const points = allocate(
      minor(SHARE_BPS_TOTAL - (sorted.length - open.length)),
      open.map((i) => (sorted[i] as ShareAmountItem).amountMinor),
    );
    const empty = open.filter((_, j) => points[j] === 0);
    if (empty.length === 0) {
      const bps = new Map(open.map((i, j) => [i, points[j] as number]));
      return sorted.map((item, i) => ({
        userId: item.userId,
        shareBps: bps.get(i) ?? 1,
      }));
    }
    for (const i of empty) reserved[i] = true;
  }
}

/** The amount texts of the people for exact parts; blank for a person without one. */
export function amountInputsOf(
  items: readonly ShareAmountItem[],
  userIds: readonly string[],
  currency: string,
): Record<string, string> {
  const byUser = new Map(items.map((item) => [item.userId, item.amountMinor]));
  return Object.fromEntries(
    userIds.map((id) => {
      const part = byUser.get(id);
      return [
        id,
        part !== undefined && part > 0 ? amountInput(part, currency) : "",
      ];
    }),
  );
}

/** The amounts the percentages book of the amount, as texts; undefined while either cannot be read. */
function percentsAsAmounts(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): Record<string, string> | undefined {
  const target = magnitudeOf(ctx.amountMinor);
  if (target === undefined) return undefined;
  const checked = validateShares(inputs.percents, ctx.userIds);
  if (checked.error) return undefined;
  const parts = [...sharePreview(target, checked.items)].map(
    ([userId, amountMinor]) => ({ userId, amountMinor }),
  );
  return amountInputsOf(parts, ctx.userIds, ctx.currency);
}

/** The percentages that book exactly these parts of `target`, or undefined when basis points cannot hold them. */
function exactPercents(
  items: readonly ShareAmountItem[],
  target: number,
): CostShareItem[] | undefined {
  const bps = sharesFromAmounts(items);
  const back = sharePreview(target, bps);
  return items.every((item) => back.get(item.userId) === item.amountMinor)
    ? bps
    : undefined;
}

export type CheckedParts = {
  /** Each person's parts as a whole number, the people with something only, in the order asked for. */
  parts: { userId: string; parts: number }[];
  totalParts: number;
  /** A text is not a whole number or is too large. */
  invalid: boolean;
  /** What these parts come to of the amount, to the cent (the people with nothing left out); empty while the amount is not known. */
  items: ShareAmountItem[];
  /** The absolute amount the parts divide; undefined while the amount is not known. */
  targetMinor: number | undefined;
  error: string | undefined;
};

/**
 * `target` divided in proportion to the parts, to the cent: the people in id order (`compareIds`, like the server) and the
 * largest remainder, so what is left over goes to the biggest fractions and the earlier id on a tie. A person whose part
 * comes to nothing is left out (the server takes positive amounts only).
 */
export function partsToAmounts(
  parts: readonly { userId: string; parts: number }[],
  target: number,
): ShareAmountItem[] {
  const sorted = [...parts].sort((a, b) => compareIds(a.userId, b.userId));
  if (sorted.length === 0) return [];
  const shares = allocate(
    minor(target),
    sorted.map((part) => part.parts),
  );
  const byId = new Map(sorted.map((part, i) => [part.userId, shares[i] ?? 0]));
  return parts.flatMap((part) => {
    const amountMinor = byId.get(part.userId) ?? 0;
    return amountMinor > 0 ? [{ userId: part.userId, amountMinor }] : [];
  });
}

/** Reads the parts of the given people, in that order: whole numbers, blank and 0 bear nothing. */
export function checkParts(
  texts: Record<string, string>,
  userIds: readonly string[],
  amountMinor: number | undefined,
): CheckedParts {
  const parts: CheckedParts["parts"] = [];
  let invalid = false;
  for (const userId of userIds) {
    const text = (texts[userId] ?? "").trim();
    if (text === "") continue;
    if (!/^\d{1,7}$/.test(text) || Number(text) > MAX_PARTS) {
      invalid = true;
      continue;
    }
    if (Number(text) > 0) parts.push({ userId, parts: Number(text) });
  }
  const totalParts = parts.reduce((sum, part) => sum + part.parts, 0);
  const targetMinor = magnitudeOf(amountMinor);
  const error = invalid
    ? m.cost_share_parts_invalid()
    : parts.length === 0
      ? m.cost_shares_empty()
      : undefined;
  return {
    parts,
    totalParts,
    invalid,
    items:
      !error && targetMinor !== undefined
        ? partsToAmounts(parts, targetMinor)
        : [],
    targetMinor,
    error,
  };
}

/** The most a part may be to be offered as the start of a split in parts (3 : 2 is a start, 3333 : 6667 is not). */
const MAX_SEED_PART = 100;

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Small whole numbers in the proportion of `values`, or undefined when they do not reduce to anything readable. */
export function reducedParts(values: readonly number[]): number[] | undefined {
  const divisor = values.reduce(gcd, 0);
  if (divisor === 0) return undefined;
  const reduced = values.map((value) => value / divisor);
  return Math.max(...reduced) <= MAX_SEED_PART ? reduced : undefined;
}

/**
 * The parts to start from when the person switches to parts: the proportion of what the split says now (percentages or
 * amounts) where that reduces to small numbers (60 % / 40 % is 3 : 2, 42.50 / 57.50 is 17 : 23), else everybody one.
 */
function seededParts(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): Record<string, string> {
  const shown = normalized(inputs, ctx);
  let weights: { userId: string; weight: number }[] = [];
  if (shown.splitBy === "amount") {
    const read = readAmounts(shown.amounts, ctx.userIds, ctx.currency);
    if (!read.invalid && !read.negative && !read.tooLarge) {
      weights = read.items.map((i) => ({
        userId: i.userId,
        weight: i.amountMinor,
      }));
    }
  } else {
    const parsed = parseShares(shown.percents, ctx.userIds);
    if (parsed.invalid.length === 0) {
      weights = parsed.items.map((i) => ({
        userId: i.userId,
        weight: i.shareBps,
      }));
    }
  }
  const reduced = reducedParts(weights.map((w) => w.weight));
  if (!reduced) return equalParts(ctx.userIds);
  const byId = new Map(weights.map((w, i) => [w.userId, reduced[i] as number]));
  return Object.fromEntries(
    ctx.userIds.map((id) => [id, byId.has(id) ? String(byId.get(id)) : ""]),
  );
}

/**
 * The parts the person typed before leaving parts, while the amounts typed since still come to exactly what they give: the
 * way back to parts shows the parts that made them (2 : 1) and not a new proportion worked out from the amounts.
 */
function partsStillTrue(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): Record<string, string> | undefined {
  const target = magnitudeOf(ctx.amountMinor);
  if (!inputs.parts || inputs.typedIn !== "amount" || target === undefined) {
    return undefined;
  }
  const typed = checkParts(inputs.parts, ctx.userIds, ctx.amountMinor);
  const amounts = checkShareAmounts(
    inputs.amounts,
    ctx.userIds,
    target,
    ctx.currency,
  );
  if (typed.error || amounts.error) return undefined;
  const same =
    typed.items.length === amounts.items.length &&
    typed.items.every(
      (item) =>
        amounts.items.find((other) => other.userId === item.userId)
          ?.amountMinor === item.amountMinor,
    );
  return same ? inputs.parts : undefined;
}

/** One part for everybody. */
function equalParts(userIds: readonly string[]): Record<string, string> {
  return Object.fromEntries(userIds.map((id) => [id, "1"]));
}

/**
 * What leaving parts for another way starts from: parts the person typed are worked out into amounts (they are the exact
 * split they stand for), parts that were only a start change nothing (the way the person typed before is still theirs).
 */
function leavingParts(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): CustomSplitInputs {
  if (inputs.typedIn === "parts") {
    const checked = checkParts(
      inputs.parts ?? {},
      ctx.userIds,
      ctx.amountMinor,
    );
    if (!checked.error && checked.items.length > 0) {
      return {
        ...inputs,
        splitBy: "amount",
        amounts: amountInputsOf(checked.items, ctx.userIds, ctx.currency),
        typedIn: "amount",
      };
    }
  }
  return {
    ...inputs,
    splitBy: inputs.typedIn === "amount" ? "amount" : "percent",
  };
}

/** The inputs as they are shown: in amount mode, amounts nobody typed follow the percentages and so the entry's amount. */
export function normalized(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): CustomSplitInputs {
  if (inputs.splitBy !== "amount" || inputs.typedIn === "amount") return inputs;
  const amounts = percentsAsAmounts(inputs, ctx);
  return amounts ? { ...inputs, amounts } : inputs;
}

/** The inputs after the person typed `text` for `userId` in the way on screen. */
export function withInput(
  inputs: CustomSplitInputs,
  userId: string,
  text: string,
  ctx: SplitContext,
): CustomSplitInputs {
  const shown = normalized(inputs, ctx);
  if (shown.splitBy === "parts") {
    return {
      ...shown,
      parts: { ...shown.parts, [userId]: text },
      typedIn: "parts",
    };
  }
  return shown.splitBy === "amount"
    ? {
        ...shown,
        amounts: { ...shown.amounts, [userId]: text },
        typedIn: "amount",
      }
    : {
        ...shown,
        percents: { ...shown.percents, [userId]: text },
        typedIn: "percent",
      };
}

/**
 * The inputs after switching between percent, amount and parts. The target way is refilled from the other one unless the
 * person typed into the target last, and only where that books exactly the same parts: percent to amount always (with an
 * amount to divide), amount to percent only when every part comes back to the cent. Parts the person typed leave as the
 * amounts they come to (`leavingParts`); parts are entered with a start taken from the split as it stands (`seededParts`).
 */
export function switchedTo(
  inputs: CustomSplitInputs,
  splitBy: string,
  ctx: SplitContext,
): CustomSplitInputs {
  if (splitBy === inputs.splitBy || !isSplitBy(splitBy)) return inputs;
  if (inputs.splitBy === "parts") {
    return switchedTo(leavingParts(inputs, ctx), splitBy, ctx);
  }
  if (splitBy === "parts") {
    const shown = normalized(inputs, ctx);
    return {
      ...shown,
      splitBy,
      parts:
        inputs.typedIn === "parts"
          ? shown.parts
          : (partsStillTrue(inputs, ctx) ?? seededParts(inputs, ctx)),
    };
  }
  const switched: CustomSplitInputs = { ...normalized(inputs, ctx), splitBy };
  if (inputs.typedIn === splitBy) return switched;
  if (splitBy === "amount") {
    const amounts = percentsAsAmounts(switched, ctx);
    return amounts ? { ...switched, amounts } : switched;
  }
  const target = magnitudeOf(ctx.amountMinor);
  if (target === undefined) return switched;
  const checked = checkShareAmounts(
    switched.amounts,
    ctx.userIds,
    target,
    ctx.currency,
  );
  const exact = checked.error
    ? undefined
    : exactPercents(checked.items, target);
  return exact
    ? { ...switched, percents: sharesToInputs(exact, ctx.userIds) }
    : switched;
}

/** Everybody the same: percentages as evenly as basis points allow, amounts to the cent (the remainder to the first ones). */
export function spread(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): CustomSplitInputs {
  if (inputs.splitBy === "parts") {
    return { ...inputs, parts: equalParts(ctx.userIds), typedIn: "parts" };
  }
  if (inputs.splitBy !== "amount") {
    return {
      ...inputs,
      percents: equalShares(ctx.userIds),
      typedIn: "percent",
    };
  }
  const target = magnitudeOf(ctx.amountMinor);
  if (target === undefined || ctx.userIds.length === 0) return inputs;
  const parts = allocate(
    minor(target),
    ctx.userIds.map(() => 1),
  ).map((part, i) => ({
    userId: ctx.userIds[i] as string,
    amountMinor: part,
  }));
  return {
    ...inputs,
    amounts: amountInputsOf(parts, ctx.userIds, ctx.currency),
    typedIn: "amount",
  };
}

/**
 * What is still open of the amount, offered to a person whose field is empty (or 0) while the other fields are readable;
 * undefined when there is nothing to offer.
 */
export function restFor(
  inputs: CustomSplitInputs,
  userId: string,
  ctx: SplitContext,
): number | undefined {
  if (inputs.splitBy !== "amount") return undefined;
  const target = magnitudeOf(ctx.amountMinor);
  if (target === undefined) return undefined;
  const shown = normalized(inputs, ctx).amounts;
  const own = trimAmount(shown[userId] ?? "");
  if (own !== "" && readAmount(own, ctx.currency) !== 0) return undefined;
  const checked = checkShareAmounts(shown, ctx.userIds, target, ctx.currency);
  if (checked.invalid) return undefined;
  const rest = target - checked.totalMinor;
  return rest > 0 ? rest : undefined;
}

/** The inputs after the person took the rest for `userId`. */
export function withRest(
  inputs: CustomSplitInputs,
  userId: string,
  ctx: SplitContext,
): CustomSplitInputs {
  const rest = restFor(inputs, userId, ctx);
  if (rest === undefined) return inputs;
  const shown = normalized(inputs, ctx);
  return {
    ...shown,
    amounts: { ...shown.amounts, [userId]: amountInput(rest, ctx.currency) },
    typedIn: "amount",
  };
}

/** The exact parts to send: the amounts as shown, read. */
export function checkedAmountsOf(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): CheckedAmounts {
  if (inputs.splitBy === "parts") {
    const checked = checkParts(
      inputs.parts ?? {},
      ctx.userIds,
      ctx.amountMinor,
    );
    return {
      items: checked.items,
      totalMinor: checked.items.reduce(
        (sum, item) => sum + item.amountMinor,
        0,
      ),
      targetMinor: checked.targetMinor,
      invalid: checked.invalid,
      error: checked.error,
    };
  }
  return checkShareAmounts(
    normalized(inputs, ctx).amounts,
    ctx.userIds,
    ctx.amountMinor,
    ctx.currency,
  );
}

/** What stops the split from being saved, on the field the server would name. */
export function customSplitError(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): { field: "shares" | "shareAmounts"; message: string } | undefined {
  if (inputs.splitBy === "amount" || inputs.splitBy === "parts") {
    const error = checkedAmountsOf(inputs, ctx).error;
    return error ? { field: "shareAmounts", message: error } : undefined;
  }
  const error = validateShares(inputs.percents, ctx.userIds).error;
  return error ? { field: "shares", message: error } : undefined;
}

/** Whether the person typed amounts that the percentages on screen do not book exactly (they stay under "amount"). */
function amountsLostInPercent(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): boolean {
  if (inputs.splitBy !== "percent" || inputs.typedIn !== "amount") return false;
  const target = magnitudeOf(ctx.amountMinor);
  if (target === undefined) return false;
  const checked = checkShareAmounts(
    inputs.amounts,
    ctx.userIds,
    target,
    ctx.currency,
  );
  return !checked.error && exactPercents(checked.items, target) === undefined;
}

export type CustomSplitField = {
  userId: string;
  value: string;
  /** The text cannot be read (blank and 0 can: they bear nothing). */
  invalid: boolean;
  /** What "take the rest" would give this person; undefined when it is not offered. */
  restMinor: number | undefined;
};

export type CustomSplitView = {
  splitBy: SplitBy;
  byAmount: boolean;
  byParts: boolean;
  fields: CustomSplitField[];
  status: SplitStatus | undefined;
  /** The split can be saved as it stands. */
  ok: boolean;
  canSpread: boolean;
  /** The typed amounts cannot be held by percentages: the percent fields stayed as they were. */
  note: boolean;
  /** In amount mode, once the parts add up: the basis points each part stands for. */
  bps: Map<string, number>;
  /** In parts mode, once the amount is known: what each person's parts come to, to the cent. */
  previews: Map<string, number>;
};

/** "Summe: 3 Anteile", or what is wrong with the parts. */
function partsStatus(checked: CheckedParts): SplitStatus {
  return checked.error
    ? { tone: "bad", text: checked.error }
    : {
        tone: "ok",
        text: m.cost_share_parts_total({ count: checked.totalParts }),
      };
}

/** Everything the split editor shows for the inputs as they stand. */
export function customSplitView(
  split: CustomSplitInputs,
  ctx: SplitContext,
): CustomSplitView {
  const inputs = normalized(split, ctx);
  const byAmount = inputs.splitBy === "amount";
  const byParts = inputs.splitBy === "parts";
  const values = byAmount
    ? inputs.amounts
    : byParts
      ? (inputs.parts ?? {})
      : inputs.percents;
  const unreadablePercents = new Set(
    byAmount || byParts
      ? []
      : parseShares(inputs.percents, ctx.userIds).invalid,
  );
  const checkedParts = byParts
    ? checkParts(inputs.parts ?? {}, ctx.userIds, ctx.amountMinor)
    : undefined;
  const unreadableParts = new Set(
    byParts
      ? ctx.userIds.filter((id) => {
          const text = (values[id] ?? "").trim();
          return text !== "" && !/^\d{1,7}$/.test(text);
        })
      : [],
  );
  const fields = ctx.userIds.map((userId) => {
    const value = values[userId] ?? "";
    return {
      userId,
      value,
      invalid: byAmount
        ? amountUnreadable(value, ctx.currency)
        : byParts
          ? unreadableParts.has(userId) || Number(value) > MAX_PARTS
          : unreadablePercents.has(userId),
      restMinor: restFor(inputs, userId, ctx),
    };
  });
  let status: SplitStatus | undefined;
  let ok: boolean;
  let bps = new Map<string, number>();
  let previews = new Map<string, number>();
  if (checkedParts) {
    status = partsStatus(checkedParts);
    ok = !checkedParts.error && checkedParts.targetMinor !== undefined;
    previews = new Map(
      checkedParts.items.map((item) => [item.userId, item.amountMinor]),
    );
  } else if (byAmount) {
    const checked = checkShareAmounts(
      inputs.amounts,
      ctx.userIds,
      ctx.amountMinor,
      ctx.currency,
    );
    status = shareAmountsStatus(checked, ctx.currency);
    ok = !checked.error && checked.targetMinor !== undefined;
    if (ok) {
      bps = new Map(
        sharesFromAmounts(checked.items).map((s) => [s.userId, s.shareBps]),
      );
    }
  } else {
    status = percentStatus(inputs.percents, ctx.userIds);
    ok = !validateShares(inputs.percents, ctx.userIds).error;
  }
  return {
    splitBy: inputs.splitBy,
    byAmount,
    byParts,
    fields,
    status,
    ok,
    canSpread: !byAmount || magnitudeOf(ctx.amountMinor) !== undefined,
    note: amountsLostInPercent(inputs, ctx),
    bps,
    previews,
  };
}
