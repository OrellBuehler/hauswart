import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
import { formatList } from "#lib/format.ts";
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

/** Years as few words as they take: runs of consecutive years as ranges ("2019–2025"), the rest listed. */
export function yearRanges(years: readonly number[]): string {
  const sorted = [...new Set(years)].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (
      j + 1 < sorted.length &&
      sorted[j + 1] === (sorted[j] as number) + 1
    ) {
      j++;
    }
    runs.push(j === i ? String(sorted[i]) : `${sorted[i]}–${sorted[j]}`);
    i = j + 1;
  }
  return formatList(runs);
}

/** Where the entries booked are in the list of costs, when that is not just the current year (which it opens on). */
function yearsSentence(
  years: readonly number[],
  currentYear: number,
): string | undefined {
  if (years.length === 0 || years.every((year) => year === currentYear)) {
    return undefined;
  }
  const latest = String(Math.max(...years));
  return new Set(years).size === 1
    ? m.costs_import_done_year({ year: latest })
    : m.costs_import_done_years({ years: yearRanges(years), latest });
}

/**
 * What the done card says. After a booking whose answer got lost and a second attempt, rows the first attempt booked come
 * back as already imported: that is booked, not "nothing booked". Entries in other years than the current one are named
 * with the year the list opens on (`bookedListQuery`).
 */
export function doneWording(
  result: CostImportResult,
  afterLostAnswer: boolean,
  currentYear: number,
): { wrote: boolean; title: string; description: string } {
  const booked = result.booked ?? {
    entries: 0,
    payments: 0,
    tagsCreated: 0,
    years: [],
  };
  const wrote = booked.entries + booked.payments > 0;
  const already = result.counts.alreadyImported;
  const years = wrote ? yearsSentence(booked.years, currentYear) : undefined;
  const sentences = (...parts: (string | undefined)[]) =>
    parts.filter((part) => part !== undefined).join(" ");
  if (afterLostAnswer && already > 0) {
    return {
      wrote: true,
      title: wrote
        ? m.costs_import_done_title({
            what: bookingWhat(booked.entries, booked.payments),
          })
        : m.costs_import_done_booked_title(),
      description: sentences(
        years,
        m.costs_import_done_earlier({ count: already }),
      ),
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
          ? sentences(
              years,
              m.costs_import_done_tags({ count: booked.tagsCreated }),
            )
          : (years ?? m.costs_import_done_hint()),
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

/**
 * What the list of issues holds: the rows to check (errors, warnings, duplicates) and, at its end, the total lines, which
 * are information only. `errors` are the rows whose errors stop them, as the summary counts them: a row booked before only
 * shows what it cannot read, and a row the person left out is not booked either way.
 */
export function issueCounts(result: CostImportResult): {
  checks: number;
  errors: number;
  footers: number;
} {
  let footers = 0;
  let errors = 0;
  for (const row of result.issues) {
    if (row.skipReason === "footer") {
      footers++;
    } else if (
      row.errors.length > 0 &&
      !row.alreadyImported &&
      row.skipReason !== "override"
    ) {
      errors++;
    }
  }
  return { checks: result.issues.length - footers, errors, footers };
}

/**
 * Whether the summary names the total lines itself: only when the issues do not list every one of them (the list was cut
 * before its end), so they are said once.
 */
export function footersNotListed(result: CostImportResult): boolean {
  return issueCounts(result).footers < result.counts.footer;
}

/** The sheets to pick from after a refusal: those it names (a sheet without a header row or over a cap), else those known. */
export function sheetsAfterFailure(
  known: CostImportResult["sheets"],
  failure: ImportFailure,
): CostImportResult["sheets"] {
  return failure.sheets ?? known;
}

/**
 * The sheet and header row pickers, null while there is nothing to pick. `header`: the header row can be picked, with an
 * answer or when none was found; a sheet refused for its size (and no answer kept) only offers the other sheets. `sheet` is
 * the one asked for, else the one read.
 */
export function sheetChoice(input: {
  result: CostImportResult | null;
  failure: ImportFailure | null;
  knownSheets: CostImportResult["sheets"];
  form: ImportForm;
}): {
  sheets: CostImportResult["sheets"];
  sheet: string | undefined;
  header: boolean;
} | null {
  const { result, failure, knownSheets, form } = input;
  const header = result !== null || failure?.code === "no_header_row";
  if (!header && knownSheets.length < 2) return null;
  return {
    sheets: knownSheets,
    sheet: form.sheet ?? result?.sheet ?? failure?.sheet,
    header,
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
