import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  allAlreadyImported,
  hasSomethingToBook,
  type ImportFailure,
  type ImportForm,
} from "./import-form";

/*
 * What the import page decides from its state: whether the answer on screen is the one for the form, why booking is off,
 * which refusals take the answer away, what booking would and did do. The page only keeps the state.
 */

export type PageState = {
  /** The last answer that was applied. */
  result: CostImportResult | null;
  /** The form that answer was asked for. */
  answeredForm: ImportForm | null;
  form: ImportForm;
  /** A request is on its way or waits for its turn. */
  pending: boolean;
  /** Seconds the request waits for the page's own budget of requests a minute; 0 when it does not wait. */
  waitSeconds: number;
  failure: ImportFailure | null;
  /** What stops the per-person columns from being sent. */
  problem: string | undefined;
  /** The currency typed is not a code. */
  currencyError: string | undefined;
  /** A currency was typed and the field not left yet: what goes out is still the one before. */
  currencyUncommitted: boolean;
};

/** The answer on screen is not the one for what the form says now. */
export function previewStale(state: PageState): boolean {
  return (
    state.pending ||
    state.currencyUncommitted ||
    (state.result !== null && state.answeredForm !== state.form)
  );
}

export type BookingBlockReason =
  | "waiting"
  | "updating"
  | "failed"
  | "problem"
  | "currency"
  | "currency_pending"
  | "nothing_new"
  | "nothing";

/** Why booking is off, in the words the booking bar shows; undefined when the answer on screen can be booked. */
export function bookingBlock(
  state: PageState,
): { reason: BookingBlockReason; text: string } | undefined {
  if (state.pending && state.waitSeconds > 0) {
    return {
      reason: "waiting",
      text: m.costs_import_waiting({ seconds: state.waitSeconds }),
    };
  }
  if (state.pending) {
    return { reason: "updating", text: m.costs_import_updating() };
  }
  if (state.failure) {
    return { reason: "failed", text: m.costs_import_bar_failed() };
  }
  if (state.problem) return { reason: "problem", text: state.problem };
  if (state.currencyError) {
    return { reason: "currency", text: state.currencyError };
  }
  if (state.currencyUncommitted) {
    return {
      reason: "currency_pending",
      text: m.costs_import_bar_currency_pending(),
    };
  }
  if (state.result && state.answeredForm !== state.form) {
    return { reason: "updating", text: m.costs_import_updating() };
  }
  if (state.result && allAlreadyImported(state.result)) {
    return { reason: "nothing_new", text: m.costs_import_nothing_new() };
  }
  if (!state.result || !hasSomethingToBook(state.result)) {
    return { reason: "nothing", text: m.costs_import_nothing_to_book() };
  }
  return undefined;
}

/**
 * Whether a refusal takes the answer on screen away: a file that cannot be read, and a sheet that cannot be read at all
 * (no header row, unknown). A sheet over a cap, a mapping that books too much, a busy importer and the like keep it, dimmed,
 * with the sheets to pick another one.
 */
export function failureClearsAnswer(failure: ImportFailure): boolean {
  return (
    failure.fileProblem ||
    failure.code === "no_header_row" ||
    failure.code === "unknown_sheet"
  );
}

/** A booking the page does not send, because the server is certain to refuse it. */
export class BookingNotSent extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookingNotSent";
  }
}

/** Why booking is not sent at all: rows have errors and the person did not tick to leave them out. */
export function bookingRefusal(
  result: CostImportResult,
  skipInvalid: boolean,
): string | undefined {
  return result.counts.invalid > 0 && !skipInvalid
    ? m.costs_import_skip_invalid_needed({ count: result.counts.invalid })
    : undefined;
}

/** "5 Einträge", "4 Zahlungen" or "5 Einträge und 4 Zahlungen". */
export function bookingWhat(entries: number, payments: number): string {
  if (payments === 0) return m.costs_import_n_entries({ count: entries });
  if (entries === 0) return m.costs_import_n_payments({ count: payments });
  return m.costs_import_and({
    a: m.costs_import_n_entries({ count: entries }),
    b: m.costs_import_n_payments({ count: payments }),
  });
}

/**
 * What the done card says. After a booking whose answer got lost and a second attempt, rows the first attempt booked come
 * back as already imported: that is booked, not "nothing booked".
 */
export function doneWording(
  result: CostImportResult,
  afterLostAnswer: boolean,
): { wrote: boolean; title: string; description: string } {
  const booked = result.booked ?? { entries: 0, payments: 0, tagsCreated: 0 };
  const wrote = booked.entries + booked.payments > 0;
  const already = result.counts.alreadyImported;
  if (afterLostAnswer && already > 0) {
    return {
      wrote: true,
      title: wrote
        ? m.costs_import_done_title({
            what: bookingWhat(booked.entries, booked.payments),
          })
        : m.costs_import_done_booked_title(),
      description: m.costs_import_done_earlier({ count: already }),
    };
  }
  if (wrote) {
    return {
      wrote,
      title: m.costs_import_done_title({
        what: bookingWhat(booked.entries, booked.payments),
      }),
      description:
        booked.tagsCreated > 0
          ? m.costs_import_done_tags({ count: booked.tagsCreated })
          : m.costs_import_done_hint(),
    };
  }
  return {
    wrote,
    title: m.costs_import_done_nothing_title(),
    description:
      already > 0
        ? m.costs_import_done_already({ count: already })
        : m.costs_import_done_nothing(),
  };
}

/** The first row of the last page when the rows shrank below the page on screen. */
export function clampOffset(
  offset: number,
  total: number,
  pageSize: number,
): number {
  if (offset < total || offset === 0) return offset;
  return total === 0 ? 0 : Math.floor((total - 1) / pageSize) * pageSize;
}

/** A currency as typed: upper case letters; "" is the household's; anything else but three letters is refused. */
export function currencyInput(text: string): {
  value?: string;
  error?: string;
} {
  const letters = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (letters === "") return { value: "" };
  if (/^[A-Z]{3}$/.test(letters)) return { value: letters };
  return { error: m.cost_currency_invalid() };
}

/** The currency rows take that name none, for the confirmation. */
export function defaultCurrencyNote(result: CostImportResult): string {
  const currency = result.defaults.currency;
  return result.mapping.columns.currency === null
    ? m.costs_import_confirm_currency_all({ currency })
    : m.costs_import_confirm_currency_rest({ currency });
}

/**
 * Where keyboard focus goes after a decided row left the list of issues: the row now at its place (or the last one), null
 * for the list's heading when none is left, undefined while the row is still listed (the focus is where it was).
 */
export function nextFocusRow(
  rows: readonly number[],
  decided: { row: number; index: number },
): number | null | undefined {
  if (rows.includes(decided.row)) return undefined;
  if (rows.length === 0) return null;
  return rows[Math.min(decided.index, rows.length - 1)] as number;
}
