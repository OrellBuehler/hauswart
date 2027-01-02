import {
  COST_CATEGORY_COUNTS_AS_EXPENSE,
  type CostCategory,
  type CostDeductible,
  type CostSplitMode,
} from "#lib/api/enums.ts";
import {
  COST_TITLE_MAX,
  MAX_COST_MINOR,
  SHARE_BPS_TOTAL,
  createCostRequestSchema,
  updateCostRequestSchema,
  type CostEntry,
  type CreateCostRequest,
  type UpdateCostRequest,
} from "#lib/api/schemas/costs.ts";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { currencySchema } from "#lib/api/schemas/household.ts";
import { isValidDate } from "#lib/dates.ts";
import { formatMoney, readMoney } from "#lib/format-money.ts";
import {
  allocate,
  compareIds,
  currencyExponent,
  minor,
  toDecimalString,
} from "#lib/money.ts";
import { m } from "#lib/paraglide/messages.js";
import { issuesToErrors } from "#lib/tasks/field-errors.ts";
import { chooseEntryBook, defaultBook } from "./books";
import {
  amountInputsOf,
  checkedAmountsOf,
  customSplitError,
  type CustomSplitInputs,
  type ShareAmountItem,
  type SplitBy,
  type SplitContext,
} from "./custom-split";
import {
  emptyExchange,
  exchangeCreate,
  exchangeUpdate,
  exchangeView,
  storedExchange,
  type ExchangeDraft,
} from "./exchange-form";
import {
  checkPayers,
  emptyPayerInputs,
  inputsOfPayers,
  payerCreate,
  payerUpdate,
  type PayerInputs,
  type PayerMode,
} from "./payers";
import { categoryLabels } from "./labels";
import { bearersOf, payersOf, personRef } from "./people";
import {
  equalShares,
  sharePreview,
  sharesToInputs,
  validateShares,
  type CostShareItem,
} from "./shares";
import { sameTagIds, tagIdsOf } from "./tags";

export {
  equalShares,
  parseShares,
  sharePreview,
  sharesToInputs,
  validateShares,
  type CheckedShares,
  type CostShareItem,
  type ParsedShares,
} from "./shares";

/** What the form edits. Text fields stay text until they are checked on submit. */
export type CostDraft = {
  /** The book the entry is booked into; empty only when no book is known (the server then takes its default). */
  bookId: string;
  /** Left empty, the title is the payee, else the category (`entryTitle`). */
  title: string;
  /** The amount as typed. The sign comes from `refund`, or from a minus in the text. */
  amount: string;
  refund: boolean;
  currency: string;
  date: string;
  /** Empty while the person has not chosen one: a new entry starts without, so that nothing is booked as "other" unasked. */
  category: CostCategory | "";
  assetId: string;
  roomId: string;
  defectId: string;
  serviceLogId: string;
  payee: string;
  notes: string;
  /** The person who paid all of it (a person id: a member's user id or the id of a person outside the household); empty for nobody. */
  paidByUserId: string;
  /** One payer (`paidByUserId`), or an amount per person (`payers`). */
  payerMode: PayerMode;
  /** The amounts of several payers as typed. */
  payers: PayerInputs;
  /** The amount in another currency: the rate or what the bank charged in the household currency. */
  exchange: ExchangeDraft;
  splitMode: CostSplitMode;
  /** The person chose the split by hand, so picking another book no longer changes it. */
  splitTouched: boolean;
  /** Who shares an equal split (person ids); everybody unless the person narrows it. */
  participants: string[];
  /** Percent as typed, per person id. Blank or 0 means the person bears nothing. */
  shares: Record<string, string>;
  /**
   * How a custom split is typed: in percent (`shares`), as each person's amount (`shareAmounts`) or in parts (`shareParts`,
   * worked out into amounts). A split in parts is sent as amounts, so an entry reopens in amount mode.
   */
  customSplitBy: SplitBy;
  /** Amounts as typed (magnitudes, also for a refund), per person id. Blank or 0 means the person bears nothing. */
  shareAmounts: Record<string, string>;
  /** Parts as typed (whole numbers), per person id. Blank or 0 means the person bears nothing. */
  shareParts: Record<string, string>;
  /** The way of the custom split the person typed into last ("" for none): those texts stay, the other ways follow. */
  sharesTypedIn: SplitBy | "";
  countsAsExpense: boolean;
  /** The switch was set by hand (or the stored value differs from the category's default). */
  countsTouched: boolean;
  deductible: CostDeductible;
  /** The tags of the entry (ids), at most ten. */
  tagIds: string[];
  /**
   * The bank transaction (a pending cost suggestion of the person's finance app) the entry is tied to, picked in the
   * form; empty for none. It only goes along while it still fits the amount, currency and date of the draft.
   */
  financeSuggestionId: string;
};

/** Whether an entry of the category counts as an expense unless the person says otherwise. */
export function countsByDefault(category: CostCategory | ""): boolean {
  return category === "" || COST_CATEGORY_COUNTS_AS_EXPENSE[category];
}

export type NewDraftDefaults = {
  today: string;
  currency: string;
  /** The person adding the cost, who is most likely the one who paid. */
  paidByUserId: string;
  userIds: string[];
  /** Every cost book; the entry goes to `bookId` when that one takes entries, else to the default book. */
  books?: readonly CostBook[] | undefined;
  bookId?: string | undefined;
  assetId?: string | undefined;
  roomId?: string | undefined;
  defectId?: string | undefined;
  serviceLogId?: string | undefined;
  tagIds?: readonly string[] | undefined;
};

/**
 * The split after a book was picked. A new entry takes the book's default split unless the person already chose a
 * split by hand; an entry that exists keeps the split it has.
 */
export function splitAfterBook(
  current: Pick<CostDraft, "splitMode" | "splitTouched">,
  book: Pick<CostBook, "defaultSplitMode"> | undefined,
  isNew: boolean,
): CostSplitMode {
  return book && isNew && !current.splitTouched
    ? book.defaultSplitMode
    : current.splitMode;
}

/** The draft after a book was picked (see `splitAfterBook`). */
export function withBook(
  draft: CostDraft,
  book: Pick<CostBook, "id" | "defaultSplitMode"> | undefined,
  isNew: boolean,
): CostDraft {
  if (!book) return draft;
  return {
    ...draft,
    bookId: book.id,
    splitMode: splitAfterBook(draft, book, isNew),
  };
}

/** The book a new entry starts in: the one asked for while it takes entries, else the default book. */
export function startingBook(
  books: readonly CostBook[],
  bookId?: string | undefined,
): CostBook | undefined {
  return chooseEntryBook({ requested: bookId, books });
}

export function newDraft(defaults: NewDraftDefaults): CostDraft {
  const books = defaults.books ?? [];
  const book = startingBook(books, defaults.bookId);
  return {
    bookId: book?.id ?? "",
    title: "",
    amount: "",
    refund: false,
    currency: defaults.currency,
    date: defaults.today,
    category: "",
    assetId: defaults.assetId ?? "",
    roomId: defaults.roomId ?? "",
    defectId: defaults.defectId ?? "",
    serviceLogId: defaults.serviceLogId ?? "",
    payee: "",
    notes: "",
    paidByUserId: defaults.paidByUserId,
    payerMode: "one",
    payers: emptyPayerInputs(),
    exchange: emptyExchange(),
    splitMode: book?.defaultSplitMode ?? "ownership",
    splitTouched: false,
    participants: [...defaults.userIds],
    shares: equalShares(defaults.userIds),
    customSplitBy: "percent",
    shareAmounts: {},
    shareParts: {},
    sharesTypedIn: "",
    countsAsExpense: countsByDefault(""),
    countsTouched: false,
    deductible: "unknown",
    tagIds: [...(defaults.tagIds ?? [])],
    financeSuggestionId: "",
  };
}

/** The id of the person a bearer or payer row names: the member's user id, or the participant id of somebody outside. */
function rowId(row: {
  userId: string | null;
  participantId: string | null;
}): string {
  return row.participantId ?? row.userId ?? "";
}

/** The shares of an entry as person-id keyed basis points: everybody who bears something, people outside the household too. */
export function entryShareItems(
  entry: Pick<CostEntry, "bearers" | "shares">,
): CostShareItem[] {
  return bearersOf(entry).map((bearer) => ({
    userId: rowId(bearer),
    shareBps: bearer.shareBps,
  }));
}

/** The people an equal split is among: those that carry a share of it; everybody for any other split. */
export function entryParticipants(
  entry: Pick<CostEntry, "splitMode" | "shares" | "bearers">,
  userIds: readonly string[],
): string[] {
  const bearers = bearersOf(entry);
  if (entry.splitMode !== "equal" || bearers.length === 0) {
    return [...userIds];
  }
  const sharing = new Set(bearers.map(rowId));
  return userIds.filter((id) => sharing.has(id));
}

/** Whether the entry's custom split was entered as amounts (the server says so while its stored amounts are the parts). */
export function splitByAmount(
  entry: Pick<CostEntry, "splitMode" | "customSplitBy">,
): boolean {
  return entry.splitMode === "custom" && entry.customSplitBy === "amount";
}

/** The stored parts of an entry as positive magnitudes (what `shareAmounts` takes). */
export function storedAmounts(
  entry: Pick<CostEntry, "shares" | "bearers">,
): ShareAmountItem[] {
  return bearersOf(entry).map((bearer) => ({
    userId: rowId(bearer),
    amountMinor: Math.abs(bearer.amountMinor),
  }));
}

/** Who paid what, as the form keys it: a person id and the magnitude. */
export function entryPayerRows(
  entry: Pick<
    CostEntry,
    "payers" | "paidByUserId" | "paidByName" | "amountMinor"
  >,
): { id: string; amountMinor: number }[] {
  return payersOf(entry).map((payer) => ({
    id: rowId(payer),
    amountMinor: Math.abs(payer.amountMinor),
  }));
}

export function draftFromEntry(
  entry: CostEntry,
  userIds: readonly string[],
  household?: string,
): CostDraft {
  const byAmount = splitByAmount(entry);
  const payerRows = entryPayerRows(entry);
  const several = payerRows.length > 1;
  return {
    bookId: entry.bookId,
    title: entry.title,
    amount: toDecimalString(
      minor(Math.abs(entry.amountMinor)),
      currencyExponent(entry.currency),
    ),
    refund: entry.amountMinor < 0,
    currency: entry.currency,
    date: entry.date,
    category: entry.category,
    assetId: entry.assetId ?? "",
    roomId: entry.roomId ?? "",
    defectId: entry.defectId ?? "",
    serviceLogId: entry.serviceLogId ?? "",
    payee: entry.payee ?? "",
    notes: entry.notes ?? "",
    paidByUserId: several ? "" : (payerRows[0]?.id ?? ""),
    payerMode: several ? "several" : "one",
    payers: several ? inputsOfPayers(payerRows) : emptyPayerInputs(),
    exchange:
      household && entry.currency !== household
        ? storedExchange(entry, household)
        : emptyExchange(),
    splitMode: entry.splitMode,
    splitTouched: true,
    participants: entryParticipants(entry, userIds),
    shares:
      bearersOf(entry).length > 0
        ? sharesToInputs(entryShareItems(entry), userIds)
        : equalShares(userIds),
    customSplitBy: byAmount ? "amount" : "percent",
    shareAmounts: byAmount
      ? amountInputsOf(storedAmounts(entry), userIds, entry.currency)
      : {},
    shareParts: {},
    sharesTypedIn:
      entry.splitMode !== "custom" ? "" : byAmount ? "amount" : "percent",
    countsAsExpense: entry.countsAsExpense,
    countsTouched: entry.countsAsExpense !== countsByDefault(entry.category),
    deductible: entry.deductible,
    tagIds: tagIdsOf(entry.tags),
    financeSuggestionId: "",
  };
}

export type ParsedAmount =
  { ok: true; amountMinor: number } | { ok: false; error: string };

/** A typed amount with the separator left dangling ("12." or "12,") is read as the whole number. */
export function cleanAmount(text: string): string {
  return text.trim().replace(/[.,]$/, "");
}

/** The title of an entry: what was typed, else the payee, else the name of the category; never longer than the API takes. */
export function entryTitle(
  draft: Pick<CostDraft, "title" | "payee" | "category">,
): string {
  const text =
    draft.title.trim() ||
    draft.payee.trim() ||
    (draft.category ? categoryLabels[draft.category]() : "");
  return text.slice(0, COST_TITLE_MAX);
}

/** The costs page for the book (and year, when it is not this one) an entry was booked into. */
export function savedCostsQuery(
  saved: Pick<CostEntry, "bookId" | "date">,
  today: string,
): string {
  const params = new URLSearchParams({ book: saved.bookId });
  const year = saved.date.slice(0, 4);
  if (year !== today.slice(0, 4)) params.set("year", year);
  return `?${params.toString()}`;
}

/** The signed amount in minor units: a refund is negative, and so is anything typed with a minus. */
export function parseDraftAmount(
  amount: string,
  refund: boolean,
  currency: string,
): ParsedAmount {
  if (!currencySchema.safeParse(currency).success) {
    return { ok: false, error: m.cost_amount_needs_currency() };
  }
  const value = readMoney(cleanAmount(amount), currency);
  if (value === null) return { ok: false, error: m.field_required() };
  if (value === undefined) {
    return {
      ok: false,
      error: m.cost_amount_invalid({ decimals: currencyExponent(currency) }),
    };
  }
  if (value === 0) return { ok: false, error: m.cost_amount_zero() };
  if (Math.abs(value) > MAX_COST_MINOR) {
    return {
      ok: false,
      error: m.cost_amount_too_large({
        max: formatMoney(MAX_COST_MINOR, currency),
      }),
    };
  }
  return { ok: true, amountMinor: refund ? -Math.abs(value) : value };
}

/**
 * Each ticked person's part of an equal split, the way the server books it: the 10000 basis points are divided first
 * (largest remainder, the people in id order, so the first by id takes a leftover basis point), then the amount by those
 * shares. Dividing the amount by head count directly would show 100.00 three times for 300.00 where the entry gets
 * 100.02, 99.99 and 99.99.
 */
export function equalPreview(
  amountMinor: number,
  participantIds: readonly string[],
): Map<string, number> {
  const ids = [...participantIds].sort(compareIds);
  if (ids.length === 0) return new Map();
  const bps = allocate(
    minor(SHARE_BPS_TOTAL),
    ids.map(() => 1),
  );
  return sharePreview(
    amountMinor,
    ids.map((userId, i) => ({ userId, shareBps: bps[i] as number })),
  );
}

type Checked = {
  errors: Record<string, string>;
  amountMinor: number | undefined;
  /** The custom split in percent, checked (empty for any other split and for a split by amount or parts). */
  shares: CostShareItem[];
  /** The custom split as amounts, checked: typed as amounts, or worked out from parts (empty for any other split). */
  amounts: ShareAmountItem[];
  participants: string[];
  /** Several payers, checked (empty for one payer). */
  payerRows: ShareAmountItem[];
};

/** The custom split of the draft as the split rules take it. */
export function customSplitOf(draft: CostDraft): CustomSplitInputs {
  return {
    splitBy: draft.customSplitBy,
    percents: draft.shares,
    amounts: draft.shareAmounts,
    parts: draft.shareParts,
    typedIn: draft.sharesTypedIn,
  };
}

/** The draft with the custom split the editor changed. */
export function withCustomSplit(
  draft: CostDraft,
  split: CustomSplitInputs,
): CostDraft {
  return {
    ...draft,
    customSplitBy: split.splitBy,
    shares: split.percents,
    shareAmounts: split.amounts,
    shareParts: split.parts ?? draft.shareParts,
    sharesTypedIn: split.typedIn,
  };
}

/** Whether the draft's split is custom and goes as amounts: typed as amounts, or in parts (worked out into amounts). */
export function draftByAmount(
  draft: Pick<CostDraft, "splitMode" | "customSplitBy">,
): boolean {
  return (
    draft.splitMode === "custom" &&
    (draft.customSplitBy === "amount" || draft.customSplitBy === "parts")
  );
}

/** What the form needs to know besides the draft, for the people outside the household and the household currency. */
export type BuildOptions = {
  /** The ids among `userIds` that are people outside the household (a group book). */
  outside?: ReadonlySet<string>;
  /** The ids among `userIds` that are archived: they stay on an entry that has them, but are no longer part of "everybody". */
  archived?: ReadonlySet<string>;
  /** The household currency; without it no conversion is built. */
  household?: string;
};

const NO_PEOPLE: ReadonlySet<string> = new Set();

function check(
  draft: CostDraft,
  userIds: readonly string[],
  options: BuildOptions = {},
): Checked {
  const errors: Record<string, string> = {};
  if (!currencySchema.safeParse(draft.currency).success) {
    errors.currency = m.cost_currency_invalid();
  }
  const amount = parseDraftAmount(draft.amount, draft.refund, draft.currency);
  if (!amount.ok && !errors.currency) errors.amountMinor = amount.error;
  if (!draft.date) errors.date = m.field_required();
  else if (!isValidDate(draft.date)) errors.date = m.field_invalid_date();
  if (draft.category === "") errors.category = m.quick_category_required();

  let shares: CostShareItem[] = [];
  let amounts: ShareAmountItem[] = [];
  if (draft.splitMode === "custom") {
    const ctx: SplitContext = {
      amountMinor: amount.ok ? amount.amountMinor : undefined,
      userIds,
      currency: draft.currency,
    };
    const split = customSplitOf(draft);
    // Typed parts are checked against the amount as it stands now, so a changed amount needs parts that add up to it.
    const problem = customSplitError(split, ctx);
    if (problem) errors[problem.field] = problem.message;
    if (draftByAmount(draft)) amounts = checkedAmountsOf(split, ctx).items;
    else shares = validateShares(draft.shares, userIds).items;
  }
  const participants = chosenParticipants(draft, userIds);
  if (draft.splitMode === "equal" && participants.length === 0) {
    errors.participantIds = m.cost_for_whom_none();
  }
  let payerRows: ShareAmountItem[] = [];
  if (draft.payerMode === "several") {
    const checked = checkPayers(draft.payers, {
      amountMinor: amount.ok ? amount.amountMinor : undefined,
      ids: userIds,
      currency: draft.currency,
    });
    if (checked.error) errors.payers = checked.error;
    payerRows = checked.items;
  }
  if (options.household) {
    const view = exchangeView(draft.exchange, {
      amountMinor: amount.ok ? amount.amountMinor : undefined,
      currency: draft.currency,
      household: options.household,
    });
    Object.assign(errors, view.errors);
  }
  return {
    errors,
    amountMinor: amount.ok ? amount.amountMinor : undefined,
    shares,
    amounts,
    participants,
    payerRows,
  };
}

/** The people ticked in "Für wen", in the order of the household. */
export function chosenParticipants(
  draft: Pick<CostDraft, "participants">,
  userIds: readonly string[],
): string[] {
  const ticked = new Set(draft.participants);
  return userIds.filter((id) => ticked.has(id));
}

/** `participantIds` of an equal split: only when it is narrowed, everybody otherwise (and so everybody who joins later). */
export function narrowedParticipants(
  participants: readonly string[],
  userIds: readonly string[],
): string[] | undefined {
  return participants.length > 0 && participants.length < userIds.length
    ? [...participants]
    : undefined;
}

/**
 * The people an equal split is narrowed to as the request names them: members in `participantIds`, people outside the
 * household in `outsideParticipantIds` (only the lists that have somebody; the server takes exactly the people named).
 * Nothing when everybody is ticked (and so everybody who joins later).
 */
export function narrowedPeople(
  participants: readonly string[],
  userIds: readonly string[],
  outside: ReadonlySet<string> = NO_PEOPLE,
  archived: ReadonlySet<string> = NO_PEOPLE,
): { participantIds?: string[]; outsideParticipantIds?: string[] } | undefined {
  // Everybody means everybody who is not archived: an archived person on the entry has to be named.
  const named = participants.some((id) => archived.has(id));
  if (!named && narrowedParticipants(participants, userIds) === undefined) {
    return undefined;
  }
  const members = participants.filter((id) => !outside.has(id));
  const others = participants.filter((id) => outside.has(id));
  return {
    ...(members.length > 0 ? { participantIds: members } : {}),
    ...(others.length > 0 ? { outsideParticipantIds: others } : {}),
  };
}

/** The shares as a request names the people: a member by `userId`, somebody outside the household by `participantId`. */
export function wireShares(
  shares: readonly CostShareItem[],
  outside: ReadonlySet<string> = NO_PEOPLE,
) {
  return shares.map(({ userId, shareBps }) => ({
    ...personRef(userId, outside),
    shareBps,
  }));
}

/** The exact parts as a request names the people. */
export function wireAmounts(
  amounts: readonly ShareAmountItem[],
  outside: ReadonlySet<string> = NO_PEOPLE,
) {
  return amounts.map(({ userId, amountMinor }) => ({
    ...personRef(userId, outside),
    amountMinor,
  }));
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** The book a draft goes to: the one it names, else the one the server would pick (unknown when no books are loaded). */
function bookOf(
  draft: Pick<CostDraft, "bookId">,
  books: readonly CostBook[],
): CostBook | undefined {
  return (
    books.find((book) => book.id === draft.bookId) ??
    (draft.bookId === "" ? defaultBook(books) : undefined)
  );
}

/** Whether the tax class means anything for the draft's book; when the book is not known, the draft says. */
export function taxClassApplies(
  draft: Pick<CostDraft, "bookId">,
  books: readonly CostBook[],
): boolean {
  return bookOf(draft, books)?.taxRelevant ?? true;
}

export type BuiltBody<T> = {
  body: T | undefined;
  errors: Record<string, string>;
};

function nullable(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
}

/** The request for a new entry, or the errors that stop it. */
export function buildCreateBody(
  draft: CostDraft,
  userIds: readonly string[],
  books: readonly CostBook[] = [],
  options: BuildOptions = {},
): BuiltBody<CreateCostRequest> {
  const { errors, amountMinor, shares, amounts, participants, payerRows } =
    check(draft, userIds, options);
  if (amountMinor === undefined || Object.keys(errors).length > 0) {
    return { body: undefined, errors };
  }
  const outside = options.outside ?? NO_PEOPLE;
  const narrowed =
    draft.splitMode === "equal"
      ? narrowedPeople(participants, userIds, outside, options.archived)
      : undefined;
  const conversion = options.household
    ? exchangeCreate(draft.exchange, {
        amountMinor,
        currency: draft.currency,
        household: options.household,
      })
    : undefined;
  const body = {
    ...(draft.bookId ? { bookId: draft.bookId } : {}),
    date: draft.date,
    title: entryTitle(draft),
    amountMinor,
    currency: draft.currency,
    category: draft.category,
    assetId: draft.assetId || null,
    roomId: draft.roomId || null,
    defectId: draft.defectId || null,
    serviceLogId: draft.serviceLogId || null,
    payee: nullable(draft.payee),
    notes: nullable(draft.notes),
    ...payerCreate({
      mode: draft.payerMode,
      paidBy: draft.paidByUserId,
      rows: payerRows,
      outside,
      amountMinor,
    }),
    ...(conversion ?? {}),
    splitMode: draft.splitMode,
    // A custom split goes as one of the two, never both: the server refuses that.
    ...(draft.splitMode === "custom"
      ? draftByAmount(draft)
        ? { shareAmounts: wireAmounts(amounts, outside) }
        : { shares: wireShares(shares, outside) }
      : {}),
    ...(narrowed ?? {}),
    countsAsExpense: draft.countsAsExpense,
    // A book that is not tax relevant refuses a tax class, whatever the form held before the book was changed.
    deductible: taxClassApplies(draft, books) ? draft.deductible : "unknown",
    ...(draft.tagIds.length > 0 ? { tagIds: draft.tagIds } : {}),
    ...(draft.financeSuggestionId
      ? { financeSuggestionId: draft.financeSuggestionId }
      : {}),
  };
  const result = createCostRequestSchema.safeParse(body);
  if (!result.success) {
    return {
      body: undefined,
      errors: issuesToErrors(result.error.issues, body),
    };
  }
  return { body: result.data, errors };
}

function sameShares(
  a: readonly CostShareItem[],
  b: readonly CostShareItem[],
): boolean {
  if (a.length !== b.length) return false;
  const byUser = new Map(a.map((s) => [s.userId, s.shareBps]));
  return b.every((s) => byUser.get(s.userId) === s.shareBps);
}

/**
 * The part of a PATCH that changes the split of something that has one (a cost entry, a recurring cost) into the draft's.
 * Sending the split again would divide the amount by today's ownership shares, so it goes only when the person changed the
 * mode, the custom shares or the people an equal split is among.
 */
export function splitPatch(input: {
  splitMode: CostSplitMode;
  /** The custom shares, checked. */
  shares: readonly CostShareItem[];
  /** The people ticked for an equal split. */
  participants: readonly string[];
  userIds: readonly string[];
  current: {
    splitMode: CostSplitMode;
    shares: readonly CostShareItem[];
    participants: readonly string[];
  };
}): {
  splitMode?: CostSplitMode;
  shares?: CostShareItem[];
  participantIds?: string[];
} {
  const { splitMode, shares, participants, userIds, current } = input;
  const narrowed =
    splitMode === "equal"
      ? narrowedParticipants(participants, userIds)
      : undefined;
  if (splitMode !== current.splitMode) {
    return {
      splitMode,
      ...(splitMode === "custom" ? { shares: [...shares] } : {}),
      ...(narrowed ? { participantIds: narrowed } : {}),
    };
  }
  if (splitMode === "custom" && !sameShares(shares, current.shares)) {
    return { shares: [...shares] };
  }
  if (splitMode === "equal" && !sameIds(participants, current.participants)) {
    // An equal split is divided again among the people now ticked; without `participantIds` that is everybody.
    return {
      splitMode: "equal",
      ...(narrowed ? { participantIds: narrowed } : {}),
    };
  }
  return {};
}

function sameAmounts(
  items: readonly ShareAmountItem[],
  stored: readonly ShareAmountItem[],
): boolean {
  if (items.length !== stored.length) return false;
  const byUser = new Map(stored.map((s) => [s.userId, s.amountMinor]));
  return items.every((item) => byUser.get(item.userId) === item.amountMinor);
}

/** The people an entry has as bearers, whoever the book has now (a book change may have taken some of them away). */
function bearerIds(entry: Pick<CostEntry, "bearers" | "shares">): string[] {
  return bearersOf(entry).map(rowId);
}

/**
 * The part of a PATCH that changes an entry's split into the draft's (`splitPatch`, with a custom split typed in either
 * way, and people outside the household named by `participantId`). Exact parts (`shareAmounts`) go when the split becomes
 * one by amount, when the parts differ from the stored ones, and whenever the size of the amount changed while in amount
 * mode: without new parts the server would drop the exact ones and split the new amount by the frozen percentages.
 * Percentages (`shares`) go when the entry was stored by amount and the form is in percent, or the basis points differ. A
 * sign flip of the same size sends nothing about the split. An equal split goes again when the people ticked are not the
 * people the entry has: that includes the people a new book does not have, who are no longer ticked, so a move into it
 * says who bears the entry now (else the server refuses the move).
 */
export function entrySplitPatch(input: {
  draft: Pick<CostDraft, "splitMode" | "customSplitBy">;
  shares: readonly CostShareItem[];
  amounts: readonly ShareAmountItem[];
  participants: readonly string[];
  userIds: readonly string[];
  /** The signed amount the entry will have. */
  amountMinor: number;
  entry: Pick<
    CostEntry,
    "splitMode" | "customSplitBy" | "shares" | "bearers" | "amountMinor"
  >;
  outside?: ReadonlySet<string>;
  archived?: ReadonlySet<string>;
}): {
  splitMode?: CostSplitMode;
  shares?: ReturnType<typeof wireShares>;
  shareAmounts?: ReturnType<typeof wireAmounts>;
  participantIds?: string[];
  outsideParticipantIds?: string[];
} {
  const { draft, shares, amounts, participants, userIds, entry } = input;
  const outside = input.outside ?? NO_PEOPLE;
  const byAmount = draftByAmount(draft);
  const narrowed = () =>
    draft.splitMode === "equal"
      ? narrowedPeople(participants, userIds, outside, input.archived)
      : undefined;
  if (draft.splitMode !== entry.splitMode) {
    if (byAmount) {
      return {
        splitMode: "custom",
        shareAmounts: wireAmounts(amounts, outside),
      };
    }
    return {
      splitMode: draft.splitMode,
      ...(draft.splitMode === "custom"
        ? { shares: wireShares(shares, outside) }
        : {}),
      ...(narrowed() ?? {}),
    };
  }
  if (draft.splitMode === "custom") {
    const storedByAmount = splitByAmount(entry);
    if (byAmount) {
      const changed =
        !storedByAmount ||
        Math.abs(input.amountMinor) !== Math.abs(entry.amountMinor) ||
        !sameAmounts(amounts, storedAmounts(entry));
      return changed ? { shareAmounts: wireAmounts(amounts, outside) } : {};
    }
    if (storedByAmount || !sameShares(shares, entryShareItems(entry))) {
      return { shares: wireShares(shares, outside) };
    }
    return {};
  }
  if (draft.splitMode === "equal") {
    const stored = bearerIds(entry);
    const current = stored.length > 0 ? stored : [...userIds];
    // An equal split is divided again among the people now ticked; without a list that is everybody.
    if (!sameIds(participants, current)) {
      return { splitMode: "equal", ...(narrowed() ?? {}) };
    }
  }
  return {};
}

/**
 * The request that changes `entry` into the draft, with only what differs.
 * An empty body means nothing changed; the date, amount, currency and device of an entry a fuel log
 * entry booked (`fuelLogId`) are never sent. Sending the split again would divide
 * the amount by today's ownership shares, so it goes only when the person
 * changed the mode or the custom shares (`entrySplitPatch`).
 */
export function buildUpdateBody(
  draft: CostDraft,
  entry: CostEntry,
  userIds: readonly string[],
  books: readonly CostBook[] = [],
  options: BuildOptions = {},
): BuiltBody<UpdateCostRequest> {
  const { errors, amountMinor, shares, amounts, participants, payerRows } =
    check(draft, userIds, options);
  if (amountMinor === undefined || Object.keys(errors).length > 0) {
    return { body: undefined, errors };
  }
  const outside = options.outside ?? NO_PEOPLE;
  const patch: Record<string, unknown> = {};
  const title = entryTitle(draft);
  // A fuel log entry owns the date, amount, currency and device of the entry it booked: they stay with it.
  const owned = Boolean(entry.fuelLogId);
  // The amount and currency the entry will have.
  const nextAmount = owned ? entry.amountMinor : amountMinor;
  const nextCurrency = owned ? entry.currency : draft.currency;
  if (draft.bookId && draft.bookId !== entry.bookId) {
    patch.bookId = draft.bookId;
  }
  if (!owned && draft.date !== entry.date) patch.date = draft.date;
  if (title !== entry.title) patch.title = title;
  if (!owned && amountMinor !== entry.amountMinor) {
    patch.amountMinor = amountMinor;
  }
  if (!owned && draft.currency !== entry.currency) {
    patch.currency = draft.currency;
  }
  if (draft.category !== entry.category) patch.category = draft.category;
  if (!owned && (draft.assetId || null) !== entry.assetId) {
    patch.assetId = draft.assetId || null;
  }
  if ((draft.roomId || null) !== entry.roomId) {
    patch.roomId = draft.roomId || null;
  }
  if ((draft.defectId || null) !== entry.defectId) {
    patch.defectId = draft.defectId || null;
  }
  if ((draft.serviceLogId || null) !== entry.serviceLogId) {
    patch.serviceLogId = draft.serviceLogId || null;
  }
  if (nullable(draft.payee) !== entry.payee)
    patch.payee = nullable(draft.payee);
  if (nullable(draft.notes) !== entry.notes)
    patch.notes = nullable(draft.notes);
  Object.assign(
    patch,
    payerUpdate(
      {
        mode: draft.payerMode,
        paidBy: draft.paidByUserId,
        rows: payerRows,
        outside,
        // A fuel log entry keeps its amount, so the payers are measured against the stored one.
        amountMinor: nextAmount,
      },
      entryPayerRows(entry),
    ),
  );
  Object.assign(
    patch,
    entrySplitPatch({
      draft,
      shares,
      amounts,
      participants,
      userIds,
      amountMinor: nextAmount,
      entry,
      outside,
      ...(options.archived ? { archived: options.archived } : {}),
    }),
  );
  if (options.household) {
    Object.assign(
      patch,
      exchangeUpdate(
        draft.exchange,
        {
          amountMinor: nextAmount,
          currency: nextCurrency,
          household: options.household,
        },
        {
          amountMinor: entry.amountMinor,
          currency: entry.currency,
          exchangeRate: entry.exchangeRate,
          convertedAmountMinor: entry.convertedAmountMinor,
        },
      ) ?? {},
    );
  }
  // The server moves the flag along with a category change unless it is sent,
  // so a category change always carries what the person sees.
  if (
    draft.countsAsExpense !== entry.countsAsExpense ||
    draft.category !== entry.category
  ) {
    patch.countsAsExpense = draft.countsAsExpense;
  }
  // In a book that is not tax relevant the class is not offered, and the server keeps or resets it by itself.
  if (draft.deductible !== entry.deductible && taxClassApplies(draft, books)) {
    patch.deductible = draft.deductible;
  }
  // The tags are replaced as a whole, so they go only when the set changed.
  if (!sameTagIds(draft.tagIds, tagIdsOf(entry.tags))) {
    patch.tagIds = draft.tagIds;
  }
  // An entry that is tied to a finance item already cannot be tied again.
  if (draft.financeSuggestionId && !entry.financeLinked) {
    patch.financeSuggestionId = draft.financeSuggestionId;
  }

  if (Object.keys(patch).length === 0) return { body: {}, errors };
  const result = updateCostRequestSchema.safeParse(patch);
  if (!result.success) {
    return {
      body: undefined,
      errors: issuesToErrors(result.error.issues, patch),
    };
  }
  return { body: result.data, errors };
}
