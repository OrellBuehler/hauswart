import { isApiError } from "#lib/api/errors.ts";
import {
  createSettlementRequestSchema,
  settlementForbiddenDetailsSchema,
  updateSettlementRequestSchema,
  type CreateSettlementRequest,
  type Settlement,
  type UpdateSettlementRequest,
} from "#lib/api/schemas/settlements.ts";
import { MAX_COST_MINOR } from "#lib/api/schemas/costs.ts";
import { currencySchema } from "#lib/api/schemas/household.ts";
import { isValidDate } from "#lib/dates.ts";
import { formatMoney, readMoney } from "#lib/format-money.ts";
import { currencyExponent, minor, toDecimalString } from "#lib/money.ts";
import { m } from "#lib/paraglide/messages.js";
import { issuesToErrors } from "#lib/tasks/field-errors.ts";
import { bookParam, parseBookParam } from "./books";
import type { SuggestedPayment } from "./balances";
import {
  emptyExchange,
  exchangeCreate,
  exchangeUpdate,
  exchangeView,
  storedExchange,
  type ExchangeDraft,
} from "./exchange-form";
import { MAX_YEAR, MIN_YEAR } from "./filters";
import type { BuiltBody, ParsedAmount } from "./form";
import { personRef } from "./people";
import { mayRecordPayment, type PaymentCaller } from "./settlement-rights";

/** What the settlement form edits. Text stays text until it is checked on submit. */
export type SettlementDraft = {
  /** Who paid: a person id (a member's user id, or the id of a person outside the household in a group book). */
  fromUserId: string;
  /** Who received it, like `fromUserId`. */
  toUserId: string;
  /** The amount as typed. */
  amount: string;
  currency: string;
  date: string;
  /** `""` settles across all books. */
  bookId: string;
  note: string;
  /** What the amount comes to in the household currency, for a payment in another currency. */
  exchange: ExchangeDraft;
};

/** What the builders need to know besides the draft. */
export type SettlementOptions = {
  /** The ids among the people that are outside the household (named by `participantId`). */
  outside?: ReadonlySet<string>;
  /** The household currency; without it no conversion is built. */
  household?: string;
  /**
   * Who is recording: with it a payment somebody else receives is an error on "An" before anything is sent, as the server
   * would refuse it (`mayRecordPayment`).
   */
  caller?: PaymentCaller;
};

export type SettlementDefaults = {
  today: string;
  currency: string;
  /** The book on screen, `""` for every book. */
  bookId: string;
};

/**
 * An empty form. A payment is recorded by the person who receives it, so `toUserId` is who is recording (the person
 * looking), and who paid is to be chosen.
 */
export function emptySettlementDraft(
  defaults: SettlementDefaults & { toUserId?: string },
): SettlementDraft {
  return {
    fromUserId: "",
    toUserId: defaults.toUserId ?? "",
    amount: "",
    currency: defaults.currency,
    date: defaults.today,
    bookId: defaults.bookId,
    note: "",
    exchange: emptyExchange(),
  };
}

/** "Als bezahlt erfassen": the draft that records a suggested payment as it is, the person may still change it. */
export function draftFromSuggestion(
  payment: Pick<SuggestedPayment, "fromId" | "toId" | "amountMinor">,
  defaults: SettlementDefaults,
): SettlementDraft {
  return {
    fromUserId: payment.fromId,
    toUserId: payment.toId,
    amount: toDecimalString(
      minor(payment.amountMinor),
      currencyExponent(defaults.currency),
    ),
    currency: defaults.currency,
    date: defaults.today,
    bookId: defaults.bookId,
    note: "",
    exchange: emptyExchange(),
  };
}

export function draftFromSettlement(
  settlement: Settlement,
  household?: string,
): SettlementDraft {
  return {
    fromUserId: settlement.fromUserId,
    toUserId: settlement.toUserId,
    amount: toDecimalString(
      minor(settlement.amountMinor),
      currencyExponent(settlement.currency),
    ),
    currency: settlement.currency,
    date: settlement.date,
    bookId: settlement.bookId ?? "",
    note: settlement.note ?? "",
    exchange:
      household && settlement.currency !== household
        ? storedExchange(settlement, household)
        : emptyExchange(),
  };
}

/** The other direction: who paid and who received change places. */
export function swapParties(draft: SettlementDraft): SettlementDraft {
  return {
    ...draft,
    fromUserId: draft.toUserId,
    toUserId: draft.fromUserId,
  };
}

/**
 * Whether turning the payment around leaves one the caller may record: the one who paid becomes the receiver, so a member
 * may only swap while that is themselves or somebody outside the household (an administrator always may). Open while
 * nobody has paid yet or without a caller, as the builders are.
 */
export function canSwapParties(
  draft: SettlementDraft,
  options: Pick<SettlementOptions, "caller" | "outside"> = {},
): boolean {
  if (!options.caller || !draft.fromUserId) return true;
  return mayRecordPayment(options.caller, {
    id: draft.fromUserId,
    outside: options.outside?.has(draft.fromUserId) ?? false,
  });
}

/** A payment is always positive: who paid whom says the direction, so a minus sign is an error here. */
export function parseSettlementAmount(
  amount: string,
  currency: string,
): ParsedAmount {
  if (!currencySchema.safeParse(currency).success) {
    return { ok: false, error: m.cost_amount_needs_currency() };
  }
  const value = readMoney(amount, currency);
  if (value === null) return { ok: false, error: m.field_required() };
  if (value === undefined) {
    return {
      ok: false,
      error: m.cost_amount_invalid({ decimals: currencyExponent(currency) }),
    };
  }
  if (value <= 0) return { ok: false, error: m.settlement_amount_positive() };
  if (value > MAX_COST_MINOR) {
    return {
      ok: false,
      error: m.cost_amount_too_large({
        max: formatMoney(MAX_COST_MINOR, currency),
      }),
    };
  }
  return { ok: true, amountMinor: value };
}

function nullable(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
}

function check(draft: SettlementDraft, options: SettlementOptions) {
  const errors: Record<string, string> = {};
  if (!currencySchema.safeParse(draft.currency).success) {
    errors.currency = m.cost_currency_invalid();
  }
  const amount = parseSettlementAmount(draft.amount, draft.currency);
  if (!amount.ok && !errors.currency) errors.amountMinor = amount.error;
  if (!draft.date) errors.date = m.field_required();
  else if (!isValidDate(draft.date)) errors.date = m.field_invalid_date();
  if (!draft.fromUserId) errors.fromUserId = m.field_required();
  if (!draft.toUserId) errors.toUserId = m.field_required();
  if (
    draft.fromUserId &&
    draft.toUserId &&
    draft.fromUserId === draft.toUserId
  ) {
    errors.toUserId = m.settlement_same_person();
  }
  const outside = options.outside ?? new Set<string>();
  // A person outside the household exists only in their group book: a payment across all books cannot have them.
  if (
    !draft.bookId &&
    (outside.has(draft.fromUserId) || outside.has(draft.toUserId))
  ) {
    errors.bookId = m.settlement_outside_needs_book();
  }
  if (
    options.caller &&
    draft.toUserId &&
    !errors.toUserId &&
    !mayRecordPayment(options.caller, {
      id: draft.toUserId,
      outside: outside.has(draft.toUserId),
    })
  ) {
    errors.toUserId = m.settlement_receiver_only();
  }
  if (options.household) {
    Object.assign(
      errors,
      exchangeView(draft.exchange, {
        amountMinor: amount.ok ? amount.amountMinor : undefined,
        currency: draft.currency,
        household: options.household,
      }).errors,
    );
  }
  return { errors, amountMinor: amount.ok ? amount.amountMinor : undefined };
}

/** How a request names one side of a payment: a member by `...UserId`, a person outside the household by `...ParticipantId`. */
function side(
  id: string,
  outside: ReadonlySet<string>,
  keys: {
    user: "fromUserId" | "toUserId";
    participant: "fromParticipantId" | "toParticipantId";
  },
) {
  const ref = personRef(id, outside);
  return "participantId" in ref
    ? { [keys.participant]: ref.participantId }
    : { [keys.user]: ref.userId };
}

/** The request that records the payment, or the errors that stop it. */
export function buildSettlementBody(
  draft: SettlementDraft,
  options: SettlementOptions = {},
): BuiltBody<CreateSettlementRequest> {
  const { errors, amountMinor } = check(draft, options);
  if (amountMinor === undefined || Object.keys(errors).length > 0) {
    return { body: undefined, errors };
  }
  const outside = options.outside ?? new Set<string>();
  const conversion = options.household
    ? exchangeCreate(draft.exchange, {
        amountMinor,
        currency: draft.currency,
        household: options.household,
      })
    : undefined;
  const body = {
    bookId: draft.bookId || null,
    ...side(draft.fromUserId, outside, {
      user: "fromUserId",
      participant: "fromParticipantId",
    }),
    ...side(draft.toUserId, outside, {
      user: "toUserId",
      participant: "toParticipantId",
    }),
    amountMinor,
    currency: draft.currency,
    ...(conversion ?? {}),
    date: draft.date,
    note: nullable(draft.note),
  };
  const result = createSettlementRequestSchema.safeParse(body);
  if (!result.success) {
    return {
      body: undefined,
      errors: issuesToErrors(result.error.issues, body),
    };
  }
  return { body: result.data, errors };
}

/** The request that changes `settlement` into the draft, with only what differs; an empty body means nothing changed. */
export function buildSettlementUpdate(
  draft: SettlementDraft,
  settlement: Settlement,
  options: SettlementOptions = {},
): BuiltBody<UpdateSettlementRequest> {
  const { errors, amountMinor } = check(draft, options);
  if (amountMinor === undefined || Object.keys(errors).length > 0) {
    return { body: undefined, errors };
  }
  const patch: Record<string, unknown> = {};
  const outside = options.outside ?? new Set<string>();
  // `fromUserId` of a payment holds the person's id even for somebody outside the household, so ids compare as they are.
  if (draft.fromUserId !== settlement.fromUserId) {
    Object.assign(
      patch,
      side(draft.fromUserId, outside, {
        user: "fromUserId",
        participant: "fromParticipantId",
      }),
    );
  }
  if (draft.toUserId !== settlement.toUserId) {
    Object.assign(
      patch,
      side(draft.toUserId, outside, {
        user: "toUserId",
        participant: "toParticipantId",
      }),
    );
  }
  if (amountMinor !== settlement.amountMinor) patch.amountMinor = amountMinor;
  if (draft.currency !== settlement.currency) patch.currency = draft.currency;
  if (options.household) {
    Object.assign(
      patch,
      exchangeUpdate(
        draft.exchange,
        {
          amountMinor,
          currency: draft.currency,
          household: options.household,
        },
        {
          amountMinor: settlement.amountMinor,
          currency: settlement.currency,
          exchangeRate: settlement.exchangeRate,
          convertedAmountMinor: settlement.convertedAmountMinor,
        },
      ) ?? {},
    );
  }
  if (draft.date !== settlement.date) patch.date = draft.date;
  if ((draft.bookId || null) !== settlement.bookId) {
    patch.bookId = draft.bookId || null;
  }
  if (nullable(draft.note) !== settlement.note) {
    patch.note = nullable(draft.note);
  }
  if (Object.keys(patch).length === 0) return { body: {}, errors };
  const result = updateSettlementRequestSchema.safeParse(patch);
  if (!result.success) {
    return {
      body: undefined,
      errors: issuesToErrors(result.error.issues, patch),
    };
  }
  return { body: result.data, errors };
}

/** The filters of the payments list (the book follows the switcher above it). */
export type SettlementFilters = {
  /** `""` for every book. */
  bookId: string;
  /** `null` for every year. */
  year: number | null;
  /** A user id, or `me`; empty for everybody. */
  person: string;
};

export function parseSettlementFilters(
  params: URLSearchParams,
): SettlementFilters {
  const yearText = params.get("year") ?? "";
  const year = /^\d{4}$/.test(yearText) ? Number(yearText) : null;
  return {
    bookId: parseBookParam(params.get("book")) ?? "",
    year: year !== null && year >= MIN_YEAR && year <= MAX_YEAR ? year : null,
    person: (params.get("person") ?? "").trim(),
  };
}

export function settlementFilterQuery(filters: SettlementFilters): string {
  const params = new URLSearchParams();
  params.set("book", bookParam(filters.bookId));
  if (filters.year !== null) params.set("year", String(filters.year));
  if (filters.person) params.set("person", filters.person);
  return `?${params.toString()}`;
}

/**
 * The query of the payments list. A group book's payments name people outside the household, which the list leaves out
 * unless asked (`includeOutside`): the page asks for them when the book on screen is a group book.
 */
export function settlementsQuery(
  filters: SettlementFilters,
  cursor?: string,
  includeOutside = false,
) {
  return {
    limit: 200,
    ...(cursor ? { cursor } : {}),
    ...(filters.bookId ? { bookId: filters.bookId } : {}),
    ...(filters.year !== null ? { year: filters.year } : {}),
    ...(filters.person ? { userId: filters.person } : {}),
    ...(includeOutside ? { includeOutside: "true" as const } : {}),
  };
}

/** Whether the list is narrowed by something besides the book. */
export function settlementFiltersActive(filters: SettlementFilters): boolean {
  return filters.year !== null || filters.person !== "";
}

/**
 * Whether the server refused a payment because the caller is not the one who receives it (403 with
 * `details.code` `settlement_receiver_only`), as opposed to a missing scope or credential kind.
 */
export function isReceiverOnlyRefusal(err: unknown): boolean {
  return (
    isApiError(err) &&
    err.code === "forbidden" &&
    settlementForbiddenDetailsSchema.safeParse(err.details).success
  );
}

/** Whether the viewer may change or delete `settlement`: what the server says, as before without it (`canEdit`). */
export function canEditPayment(
  settlement: Pick<Settlement, "canEdit">,
): boolean {
  return settlement.canEdit !== false;
}
