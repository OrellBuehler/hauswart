import type { CostBalances } from "../../../src/lib/api/schemas/costs";
import type { CostBook } from "../../../src/lib/api/schemas/cost-books";
import {
  allocate,
  compareIds,
  minor,
  parseAmount,
} from "../../../src/lib/money";
import type { Person, ToolContext } from "../context";
import { ToolError } from "../errors";
import { money, toMinor } from "./amounts";

/** A person the way the API's requests name them: a member by `userId`, somebody outside the household by `participantId`. */
export const named = (p: Person) =>
  p.outside ? { participantId: p.id } : { userId: p.id };

/** The one person who paid it all, as `POST|PATCH /costs` names them. */
export const paidByOf = (p: Person) =>
  p.outside ? { paidByParticipantId: p.id } : { paidByUserId: p.id };

/** The people an equal split is narrowed to: members and people outside the household are two lists of the API. */
export function narrowedTo(people: readonly Person[] | undefined) {
  const ids = (outside: boolean) => {
    const found = (people ?? []).filter((p) => p.outside === outside);
    return found.length ? found.map((p) => p.id) : undefined;
  };
  return { participantIds: ids(false), outsideParticipantIds: ids(true) };
}

const refuse = (message: string) => new ToolError("invalid_request", message);

/** The names of the people outside the household among `people`, each once; null when there are none. */
export const outsideNames = (
  people: readonly { name: string | null; outside: boolean }[],
): string[] | null => {
  const names = [
    ...new Set(people.filter((p) => p.outside).map((p) => p.name)),
  ];
  return names.length ? (names as string[]) : null;
};

/**
 * `{person: amount}` as the API's list of people with an amount in minor units. The amounts are decimals in the
 * entry's currency, positive also for a refund, and add up to `whole` (the amount without its sign); with `byParts`
 * they are parts of it instead, divided by largest remainder so they add up exactly.
 */
export async function amountsByPerson(
  ctx: ToolContext,
  book: CostBook | undefined,
  field: "payers" | "shares",
  given: Record<string, unknown>,
  whole: number,
  currency: string,
  byParts = false,
) {
  const entries = Object.entries(given);
  if (entries.length === 0) {
    throw refuse(`${field} names nobody: give a person and an amount each.`);
  }
  const people = await Promise.all(
    entries.map(([ref]) => ctx.resolvePerson(ref, book)),
  );
  const rows = entries
    .map(([ref, value], i) => ({
      person: people[i] as Person,
      text: textOf(value, ref, field),
    }))
    .sort((a, b) => compareIds(a.person.id, b.person.id));
  let amounts: number[];
  if (byParts) {
    amounts = allocate(
      minor(whole),
      rows.map((r) => parts(r.text, field)),
    );
  } else {
    amounts = rows.map((r) => {
      const amount = toMinor(r.text, currency);
      if (amount <= 0) {
        throw refuse(
          `The amounts of ${field} are positive, also for a refund.`,
        );
      }
      return amount;
    });
    const sum = amounts.reduce((a, b) => a + b, 0);
    if (sum !== whole) {
      throw refuse(
        `The ${field} add up to ${money(sum, currency)}, the amount is ${money(whole, currency)}: ${money(Math.abs(whole - sum), currency)} ${sum < whole ? "missing" : "too much"}.`,
      );
    }
  }
  return rows.flatMap((r, i) =>
    (amounts[i] as number) > 0
      ? [{ ...named(r.person), amountMinor: amounts[i] as number }]
      : [],
  );
}

/** A value of a `{person: amount}` object: text, or a number the model wrote without quotes. */
function textOf(value: unknown, ref: string, field: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw refuse(
    `The value for "${ref}" in ${field} is not an amount: give a decimal such as '42.50'.`,
  );
}

/** A number of parts ('2', '1.5') as the whole number `allocate` weighs by: thousandths of a part. */
function parts(text: string, field: string): number {
  const bad = () =>
    refuse(
      `The values of ${field} are parts when byParts is set: positive numbers such as '2' and '1', not "${text}".`,
    );
  let weight: number;
  try {
    weight = parseAmount(text, 3);
  } catch {
    throw bad();
  }
  if (weight <= 0) throw bad();
  return weight;
}

/**
 * The conversion of an entry or payment in another currency as the API takes it. `null` (clear it, when changing) and
 * `undefined` (leave it) pass through. The rate is a plain decimal; a comma is read as the point.
 */
export function conversionOf(
  ctx: ToolContext,
  exchangeRate: string | null | undefined,
  convertedAmount: string | null | undefined,
) {
  if (exchangeRate != null && convertedAmount != null) {
    throw refuse("Give exchangeRate or convertedAmount, not both.");
  }
  let convertedAmountMinor: number | null | undefined = convertedAmount as
    null | undefined;
  if (typeof convertedAmount === "string") {
    convertedAmountMinor = toMinor(convertedAmount, ctx.household.currency);
    if (convertedAmountMinor <= 0) {
      throw refuse("convertedAmount is positive, also for a refund.");
    }
  }
  return {
    exchangeRate:
      typeof exchangeRate === "string"
        ? exchangeRate.trim().replace(",", ".")
        : exchangeRate,
    convertedAmountMinor,
  };
}

/** Whether an amount in `currency` with its frozen conversion counts in the household's balances and totals. */
export function counts(
  home: string,
  row: {
    currency: string;
    convertedAmountMinor?: number | null | undefined;
    convertedCurrency?: string | null | undefined;
  },
): boolean {
  return (
    row.currency === home ||
    (row.convertedAmountMinor != null && row.convertedCurrency === home)
  );
}

/** What a missing exchange rate means, for the summary of a tool that booked or listed such an amount. */
export const NO_RATE =
  "It is in another currency without an exchange rate, so it counts in no balance or total until one is set (exchangeRate or convertedAmount; whoami shows the last rates).";

type PartyBalance = NonNullable<CostBalances["parties"]>[number];

/** One person of a balance view: what they paid and bear, the payments they made and received, and where they stand. */
export const partyRow = (p: PartyBalance, m: (n: number) => string) => ({
  person: p.name ?? p.userId ?? p.participantId,
  outside: p.outside ? true : null,
  paid: m(p.paidMinor),
  share: m(p.shareMinor),
  paymentsMade: p.sentMinor ? m(p.sentMinor) : null,
  paymentsReceived: p.receivedMinor ? m(p.receivedMinor) : null,
  balance: m(p.balanceMinor),
});

/** A payment that would square the balances (a member's or a group's): who pays whom how much. */
export const transferRow = (
  t: {
    fromName: string | null;
    fromUserId: string | null;
    fromParticipantId?: string | null;
    toName: string | null;
    toUserId: string | null;
    toParticipantId?: string | null;
    amountMinor: number;
    canRecord?: boolean | undefined;
  },
  m: (n: number) => string,
) => ({
  from: t.fromName ?? t.fromUserId ?? t.fromParticipantId,
  to: t.toName ?? t.toUserId ?? t.toParticipantId,
  amount: m(t.amountMinor),
  ...(t.canRecord === false ? { canRecord: false } : {}),
});

/** ` (= 94.32 CHF at 0.9432)`: what an amount in another currency came to, when it was converted. */
export const convertedText = (
  row: {
    convertedAmountMinor?: number | null | undefined;
    convertedCurrency?: string | null | undefined;
    exchangeRate?: string | null | undefined;
  },
  home: string,
) =>
  row.convertedAmountMinor == null
    ? ""
    : ` (= ${money(row.convertedAmountMinor, row.convertedCurrency ?? home)} at ${row.exchangeRate})`;

/** `Carla (outside, archived)`: a person of a cost book with what sets them apart. */
export const personLabel = (p: {
  name: string | null;
  outside: boolean;
  archived: boolean;
}) =>
  `${p.name}${p.outside || p.archived ? ` (${[p.outside ? "outside" : "", p.archived ? "archived" : ""].filter(Boolean).join(", ")})` : ""}`;
