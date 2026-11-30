import {
  COST_CUSTOM_SPLIT_BY,
  type CostCustomSplitBy,
} from "#lib/api/enums.ts";
import { MAX_COST_MINOR, SHARE_BPS_TOTAL } from "#lib/api/schemas/costs.ts";
import { currencySchema } from "#lib/api/schemas/household.ts";
import { formatPercent } from "#lib/format.ts";
import { formatMoney } from "#lib/format-money.ts";
import {
  allocate,
  compareIds,
  currencyExponent,
  minor,
  toDecimalString,
} from "#lib/money.ts";
import { m } from "#lib/paraglide/messages.js";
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
 * (mobile/shared/.../feature/costsplit), with the same cases in the tests.
 */

export type SplitBy = CostCustomSplitBy;

/** One person's exact part: a positive magnitude in minor units, also for a refund. */
export type ShareAmountItem = { userId: string; amountMinor: number };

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
  (COST_CUSTOM_SPLIT_BY as readonly string[]).includes(value);

const validCurrency = (currency: string) =>
  currencySchema.safeParse(currency).success;

/** Decimals of the currency; two while the code is still being typed. */
function exponentOf(currency: string): number {
  return validCurrency(currency) ? currencyExponent(currency) : 2;
}

function moneyText(value: number, currency: string): string {
  return validCurrency(currency)
    ? formatMoney(value, currency)
    : toDecimalString(minor(value), 2);
}

/** The text of an amount a person edits: "1234.50". */
function amountInput(value: number, currency: string): string {
  return toDecimalString(minor(value), exponentOf(currency));
}

/** "12." and "12," are read as typed so far: the whole number. */
function trimAmount(text: string): string {
  return text.trim().replace(/[.,]$/, "");
}

/**
 * The amount in minor units, or null when the text is not one of this currency. As in the app (`Money.parse`), up to 15
 * digits before the point are read, so a part over the cap is reported as too large rather than unreadable; such a value
 * comes back as one minor unit over `MAX_COST_MINOR`.
 */
function readAmount(text: string, currency: string): number | null {
  const decimals = exponentOf(currency);
  const match = /^([+-])?(\d+)(?:[.,](\d+))?$/.exec(
    text.trim().replace(/[\s'’]/g, ""),
  );
  if (!match) return null;
  const [, sign, whole = "", fraction = ""] = match;
  if (fraction.length > decimals || whole.length > 15) return null;
  const value =
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0");
  const magnitude =
    value > BigInt(MAX_COST_MINOR) ? MAX_COST_MINOR + 1 : Number(value);
  return sign === "-" ? -magnitude : magnitude;
}

function magnitudeOf(amountMinor: number | undefined): number | undefined {
  if (amountMinor === undefined || amountMinor === 0) return undefined;
  return Math.abs(amountMinor);
}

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
  const items: ShareAmountItem[] = [];
  let invalid = false;
  let negative = false;
  let tooLarge = false;
  for (const userId of userIds) {
    const text = trimAmount(amounts[userId] ?? "");
    if (text === "") continue;
    const value = readAmount(text, currency);
    if (value === null) invalid = true;
    else if (value < 0) negative = true;
    else if (value > MAX_COST_MINOR) tooLarge = true;
    else if (value > 0) items.push({ userId, amountMinor: value });
  }
  const totalMinor = items.reduce((sum, item) => sum + item.amountMinor, 0);
  const targetMinor = magnitudeOf(amountMinor);
  let error: string | undefined;
  if (invalid) {
    error = m.cost_amount_invalid({ decimals: exponentOf(currency) });
  } else if (negative) {
    error = m.cost_share_amounts_negative();
  } else if (tooLarge) {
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
    invalid: invalid || negative || tooLarge,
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
 * The inputs after switching between percent and amount. The target way is refilled from the other one unless the person
 * typed into the target last, and only where that books exactly the same parts: percent to amount always (with an amount
 * to divide), amount to percent only when every part comes back to the cent.
 */
export function switchedTo(
  inputs: CustomSplitInputs,
  splitBy: string,
  ctx: SplitContext,
): CustomSplitInputs {
  if (splitBy === inputs.splitBy || !isSplitBy(splitBy)) return inputs;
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
  if (inputs.splitBy === "amount") {
    const error = checkedAmountsOf(inputs, ctx).error;
    return error ? { field: "shareAmounts", message: error } : undefined;
  }
  const error = validateShares(inputs.percents, ctx.userIds).error;
  return error ? { field: "shares", message: error } : undefined;
}

/** An amount text that bears something but cannot be booked: not an amount, negative or over the cap. */
function amountUnreadable(text: string, currency: string): boolean {
  const trimmed = trimAmount(text);
  if (trimmed === "") return false;
  const value = readAmount(trimmed, currency);
  return value === null || value < 0 || value > MAX_COST_MINOR;
}

/** Whether the person typed amounts that the percentages on screen do not book exactly (they stay under "amount"). */
function amountsLostInPercent(
  inputs: CustomSplitInputs,
  ctx: SplitContext,
): boolean {
  if (inputs.splitBy === "amount" || inputs.typedIn !== "amount") return false;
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
  fields: CustomSplitField[];
  status: SplitStatus | undefined;
  /** The split can be saved as it stands. */
  ok: boolean;
  canSpread: boolean;
  /** The typed amounts cannot be held by percentages: the percent fields stayed as they were. */
  note: boolean;
  /** In amount mode, once the parts add up: the basis points each part stands for. */
  bps: Map<string, number>;
};

/** Everything the split editor shows for the inputs as they stand. */
export function customSplitView(
  split: CustomSplitInputs,
  ctx: SplitContext,
): CustomSplitView {
  const inputs = normalized(split, ctx);
  const byAmount = inputs.splitBy === "amount";
  const values = byAmount ? inputs.amounts : inputs.percents;
  const unreadablePercents = new Set(
    byAmount ? [] : parseShares(inputs.percents, ctx.userIds).invalid,
  );
  const fields = ctx.userIds.map((userId) => {
    const value = values[userId] ?? "";
    return {
      userId,
      value,
      invalid: byAmount
        ? amountUnreadable(value, ctx.currency)
        : unreadablePercents.has(userId),
      restMinor: restFor(inputs, userId, ctx),
    };
  });
  let status: SplitStatus | undefined;
  let ok: boolean;
  let bps = new Map<string, number>();
  if (byAmount) {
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
    fields,
    status,
    ok,
    canSpread: !byAmount || magnitudeOf(ctx.amountMinor) !== undefined,
    note: amountsLostInPercent(inputs, ctx),
    bps,
  };
}
