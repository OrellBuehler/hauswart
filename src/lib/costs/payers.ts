import { MAX_COST_MINOR } from "#lib/api/schemas/costs.ts";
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
import { personRef } from "./people";

/*
 * Several payers: "Anna paid 60.00, Ben 40.00". The person types an amount per person; the rules mirror the amount split
 * (a status line says what is missing or too much, "take the rest" fills the last field) but they are about who put money
 * in, so the words are their own. The request is `payers`; one payer who paid all of it stays `paidByUserId` /
 * `paidByParticipantId`, as before.
 */

/** Whether the payer field is one person (or nobody) or an amount per person. */
export type PayerMode = "one" | "several";

/**
 * What the person typed for the payers. The texts are theirs once they typed (`typed`) and stay as they are; until then
 * the amounts follow the entry's amount in the proportions of `seed` (one person who pays all of it, or what the entry's
 * payers paid), so a corrected amount does not leave a status line that says "missing" for something nobody touched.
 */
export type PayerInputs = {
  /** Amounts as typed (magnitudes) per person id. */
  texts: Record<string, string>;
  typed: boolean;
  /** Person id -> weight; the amounts the fields show while `typed` is false. */
  seed: Record<string, number>;
};

export type PayerContext = {
  /** The entry's signed amount as typed; undefined while it is unreadable. */
  amountMinor: number | undefined;
  /** The people who can have paid, in the order they are listed. */
  ids: readonly string[];
  currency: string;
};

export type PayerStatus = { tone: "ok" | "bad"; text: string };

export const emptyPayerInputs = (): PayerInputs => ({
  texts: {},
  typed: false,
  seed: {},
});

/** The inputs when "Mehrere" is picked: the payer so far pays all of it until somebody types. */
export function severalFrom(paidBy: string): PayerInputs {
  return { texts: {}, typed: false, seed: paidBy ? { [paidBy]: 1 } : {} };
}

/** The inputs of an entry that has several payers: what each paid, following the amount if it is corrected. */
export function inputsOfPayers(
  payers: readonly { id: string; amountMinor: number }[],
): PayerInputs {
  return {
    texts: {},
    typed: false,
    seed: Object.fromEntries(
      payers.map((payer) => [payer.id, Math.abs(payer.amountMinor)]),
    ),
  };
}

/** The texts the seed works out to for the amount: each person's part of it, to the cent. Nothing while the amount is unknown. */
function seededTexts(
  seed: Record<string, number>,
  ids: readonly string[],
  amountMinor: number | undefined,
  currency: string,
): Record<string, string> {
  const target = magnitudeOf(amountMinor);
  const people = ids.filter((id) => (seed[id] ?? 0) > 0).sort(compareIds);
  if (target === undefined || people.length === 0) return {};
  const parts = allocate(
    minor(target),
    people.map((id) => seed[id] as number),
  );
  return Object.fromEntries(
    people.map((id, i) => [
      id,
      (parts[i] as number) > 0 ? amountInput(parts[i] as number, currency) : "",
    ]),
  );
}

/** The amounts on screen: the person's own texts, or what the seed works out to. */
export function shownPayerTexts(
  inputs: PayerInputs,
  ctx: PayerContext,
): Record<string, string> {
  return inputs.typed
    ? inputs.texts
    : seededTexts(inputs.seed, ctx.ids, ctx.amountMinor, ctx.currency);
}

export type CheckedPayers = {
  items: PersonAmount[];
  totalMinor: number;
  /** The absolute amount the payers must add up to; undefined while the amount is not known. */
  targetMinor: number | undefined;
  /** A text is not an amount, is negative or too large. */
  invalid: boolean;
  error: string | undefined;
};

/** Reads the payers of the inputs as they are shown. */
export function checkPayers(
  inputs: PayerInputs,
  ctx: PayerContext,
): CheckedPayers {
  const read = readAmounts(shownPayerTexts(inputs, ctx), ctx.ids, ctx.currency);
  const targetMinor = magnitudeOf(ctx.amountMinor);
  let error: string | undefined;
  if (read.invalid) {
    error = m.cost_amount_invalid({ decimals: exponentOf(ctx.currency) });
  } else if (read.negative) {
    error = m.cost_share_amounts_negative();
  } else if (read.tooLarge) {
    error = m.cost_amount_too_large({
      max: moneyText(MAX_COST_MINOR, ctx.currency),
    });
  } else if (read.items.length === 0) {
    error = m.cost_payers_empty();
  } else if (targetMinor !== undefined && read.totalMinor !== targetMinor) {
    error = m.cost_payers_sum({
      total: moneyText(read.totalMinor, ctx.currency),
      amount: moneyText(targetMinor, ctx.currency),
    });
  }
  return {
    items: read.items,
    totalMinor: read.totalMinor,
    targetMinor,
    invalid: read.invalid || read.negative || read.tooLarge,
    error,
  };
}

/** "Summe: CHF 100.00", "Es fehlen noch CHF 40.00", "CHF 0.01 zu viel"; nothing while the amount is not known. */
export function payersStatus(
  checked: CheckedPayers,
  currency: string,
): PayerStatus | undefined {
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

/** The inputs after the person typed `text` for `id`: the texts as shown so far are theirs from now on. */
export function withPayerInput(
  inputs: PayerInputs,
  id: string,
  text: string,
  ctx: PayerContext,
): PayerInputs {
  const shown = shownPayerTexts(inputs, ctx);
  return { ...inputs, texts: { ...shown, [id]: text }, typed: true };
}

/**
 * What is still open of the amount, offered to a person whose field is empty (or 0) while the other fields are readable;
 * undefined when there is nothing to offer.
 */
export function payerRestFor(
  inputs: PayerInputs,
  id: string,
  ctx: PayerContext,
): number | undefined {
  const target = magnitudeOf(ctx.amountMinor);
  if (target === undefined) return undefined;
  const shown = shownPayerTexts(inputs, ctx);
  const own = trimAmount(shown[id] ?? "");
  if (own !== "" && readAmount(own, ctx.currency) !== 0) return undefined;
  const read = readAmounts(shown, ctx.ids, ctx.currency);
  if (read.invalid || read.negative || read.tooLarge) return undefined;
  const rest = target - read.totalMinor;
  return rest > 0 ? rest : undefined;
}

/** The inputs after the person took the rest for `id`. */
export function withPayerRest(
  inputs: PayerInputs,
  id: string,
  ctx: PayerContext,
): PayerInputs {
  const rest = payerRestFor(inputs, id, ctx);
  if (rest === undefined) return inputs;
  return withPayerInput(inputs, id, amountInput(rest, ctx.currency), ctx);
}

export type PayerField = {
  id: string;
  value: string;
  /** The text cannot be read (blank and 0 can: they paid nothing). */
  invalid: boolean;
  /** What "take the rest" would give this person; undefined when it is not offered. */
  restMinor: number | undefined;
};

export type PayerView = {
  fields: PayerField[];
  status: PayerStatus | undefined;
  /** The payers can be saved as they stand. */
  ok: boolean;
};

/** Everything the several-payers editor shows for the inputs as they stand. */
export function payerView(inputs: PayerInputs, ctx: PayerContext): PayerView {
  const shown = shownPayerTexts(inputs, ctx);
  const checked = checkPayers(inputs, ctx);
  return {
    fields: ctx.ids.map((id) => ({
      id,
      value: shown[id] ?? "",
      invalid: amountUnreadable(shown[id] ?? "", ctx.currency),
      restMinor: payerRestFor(inputs, id, ctx),
    })),
    status: payersStatus(checked, ctx.currency),
    ok: !checked.error && checked.targetMinor !== undefined,
  };
}

/**
 * The person who paid most, for when the person leaves "Mehrere" for one payer: the earlier id on a tie, "" when nobody is
 * named.
 */
export function mainPayer(inputs: PayerInputs, ctx: PayerContext): string {
  const { items } = checkPayers(inputs, ctx);
  let best: PersonAmount | undefined;
  for (const item of items) {
    if (
      !best ||
      item.amountMinor > best.amountMinor ||
      (item.amountMinor === best.amountMinor &&
        compareIds(item.userId, best.userId) < 0)
    ) {
      best = item;
    }
  }
  return best?.userId ?? "";
}

type WirePayer = ({ userId: string } | { participantId: string }) & {
  amountMinor: number;
};

/** What a request says about who paid. */
export type PayerRequest = {
  paidByUserId?: string | null;
  paidByParticipantId?: string;
  payers?: WirePayer[];
};

type PayerRow = { id: string; amountMinor: number };

function wireRows(
  rows: readonly PayerRow[],
  outside: ReadonlySet<string>,
): WirePayer[] {
  return rows.map((row) => ({
    ...personRef(row.id, outside),
    amountMinor: row.amountMinor,
  }));
}

/** One person (or nobody) who paid all of it. */
function onePayer(
  id: string,
  outside: ReadonlySet<string>,
): Pick<PayerRequest, "paidByUserId" | "paidByParticipantId"> {
  if (id === "") return { paidByUserId: null };
  return outside.has(id) ? { paidByParticipantId: id } : { paidByUserId: id };
}

function sameRows(a: readonly PayerRow[], b: readonly PayerRow[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((row) => [row.id, row.amountMinor]));
  return a.every((row) => byId.get(row.id) === row.amountMinor);
}

export type PayerChoice = {
  mode: PayerMode;
  /** One payer's person id, "" for nobody. */
  paidBy: string;
  /** Several: the checked rows. */
  rows: readonly PersonAmount[];
  /** The ids of the people outside the household. */
  outside: ReadonlySet<string>;
  /** The signed amount the entry will have. */
  amountMinor: number;
};

/** The payers of a new entry as the request carries them. */
export function payerCreate(choice: PayerChoice): PayerRequest {
  const rows = choice.rows.map((row) => ({
    id: row.userId,
    amountMinor: row.amountMinor,
  }));
  if (choice.mode === "several" && rows.length > 1) {
    return { payers: wireRows(rows, choice.outside) };
  }
  const only = choice.mode === "several" ? (rows[0]?.id ?? "") : choice.paidBy;
  return onePayer(only, choice.outside);
}

/**
 * The payers of a change, or nothing when they are as the entry has them. An echoed `paidByUserId` is "no change" to the
 * server while the entry has payer rows (so a client that sends back what it read keeps 60/40), which means one person
 * who is to become the only payer of such an entry is sent as `payers` with one row. `payers` go when the person changed
 * them, or the size of the amount changed while they are several (the rows then follow it).
 */
export function payerUpdate(
  choice: PayerChoice,
  entryRows: readonly PayerRow[],
): PayerRequest {
  const entryIds = entryRows.map((row) => row.id);
  if (choice.mode === "several") {
    const rows = choice.rows.map((row) => ({
      id: row.userId,
      amountMinor: row.amountMinor,
    }));
    if (sameRows(rows, entryRows)) return {};
    return rows.length > 1
      ? { payers: wireRows(rows, choice.outside) }
      : payerOne(rows[0]?.id ?? "", choice, entryIds);
  }
  return payerOne(choice.paidBy, choice, entryIds);
}

function payerOne(
  id: string,
  choice: PayerChoice,
  entryIds: readonly string[],
): PayerRequest {
  if (entryIds.length > 1) {
    if (id === "") return { paidByUserId: null };
    return {
      payers: wireRows(
        [{ id, amountMinor: Math.abs(choice.amountMinor) }],
        choice.outside,
      ),
    };
  }
  if (id === (entryIds[0] ?? "")) return {};
  return onePayer(id, choice.outside);
}

/** The entry in the payer select that stands for "an amount per person" (a person id is a UUID, so it never clashes). */
export const SEVERAL_PAYERS = "__several__";
