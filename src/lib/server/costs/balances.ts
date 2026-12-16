import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { UserRole } from "#lib/api/enums.ts";
import type {
  CostBalances,
  DashboardBalances,
} from "#lib/api/schemas/costs.ts";
import {
  mayRecordPayment,
  type PaymentCaller,
} from "#lib/costs/settlement-rights.ts";
import {
  costEntries,
  costEntryPayers,
  costEntryShares,
  settlements,
} from "#lib/server/db.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { getCostBookRow } from "./books";
import { bookEntry, bookSettlement, newLedger, personBalances } from "./ledger";
import { payerColumns, payersByEntry } from "./payers";
import { legacyPeople, partiesOf, partyRows, transferRows } from "./parties";
import { loadRoster, notInGroupBook } from "./people";
import { amountIn, countsIn, ledgerEntryOf, paymentIn } from "./spend";
import { shareColumns, sharesByEntry } from "./split";
import { settle } from "./summary";

type Db = Pick<ServiceContext, "db">;

/** The recorded payments across all books (household currency), which the view of one book leaves out. */
function crossBookSettlements(ctx: Db, currency: string) {
  const row = ctx.db
    .select({
      count: count(),
      total: sql<number | null>`sum(${amountIn(settlements, currency)})`,
    })
    .from(settlements)
    .where(and(isNull(settlements.bookId), countsIn(settlements, currency)))
    .get();
  return { count: row?.count ?? 0, totalMinor: Number(row?.total ?? 0) };
}

/**
 * Where everybody stands, all time: each person's `paid - share` over the split entries with a payer, plus the payments
 * they handed over (settlements) minus those they received. Positive means the others owe this person. Only amounts in
 * the household currency are counted (an entry or a payment in another one by its frozen conversion; `otherCurrencyCount`
 * says how many were left out because they have none).
 *
 * With a `bookId` the numbers are that book's alone, payments across all books excluded (they cannot be attributed to
 * one book): their number and total are `crossBookSettlements`, so a view of one book can say what it leaves out. Without,
 * every ordinary book counts, archived ones too (money owed does not vanish with the book) and so do payments across all
 * books; the books of a group (people outside the household, see `people.ts`) have balances of their own and are not
 * part of the household's. A group book's view lists everybody of the book (`parties`); `people` and
 * `suggestedPayments` keep their old meaning for the household (members only, and no suggestions where payments cannot be
 * told apart from those with the outside people), and `suggestedTransfers` are the fewest payments between any two people
 * that would square the balances. With a `viewer` each suggested payment says whether that person may record it
 * (`canRecord`, see `mayRecordPayment`); without one the field is left out.
 */
export function costBalances(
  ctx: Db,
  filter: { bookId?: string } = {},
  viewer?: PaymentCaller,
): CostBalances {
  const { currency } = getHousehold(ctx);
  const book = filter.bookId ? getCostBookRow(ctx, filter.bookId) : undefined;
  const roster = loadRoster(ctx, book?.id ?? null);

  const entryScope = book
    ? eq(costEntries.bookId, book.id)
    : notInGroupBook("cost_entries.book_id");
  const entries = ctx.db
    .select({
      id: costEntries.id,
      amountMinor: costEntries.amountMinor,
      currency: costEntries.currency,
      baseAmountMinor: costEntries.baseAmountMinor,
      baseCurrency: costEntries.baseCurrency,
      splitMode: costEntries.splitMode,
      paidByUserId: costEntries.paidByUserId,
    })
    .from(costEntries)
    .where(entryScope)
    .all();
  const shares = sharesByEntry(
    ctx.db
      .select(shareColumns)
      .from(costEntryShares)
      .innerJoin(costEntries, eq(costEntries.id, costEntryShares.entryId))
      .where(entryScope)
      .all(),
  );
  const payers = payersByEntry(
    ctx.db
      .select(payerColumns)
      .from(costEntryPayers)
      .innerJoin(costEntries, eq(costEntries.id, costEntryPayers.entryId))
      .where(entryScope)
      .all(),
  );
  const payments = ctx.db
    .select({
      fromUserId: settlements.fromUserId,
      fromParticipantId: settlements.fromParticipantId,
      toUserId: settlements.toUserId,
      toParticipantId: settlements.toParticipantId,
      amountMinor: settlements.amountMinor,
      currency: settlements.currency,
      baseAmountMinor: settlements.baseAmountMinor,
      baseCurrency: settlements.baseCurrency,
    })
    .from(settlements)
    .where(
      book
        ? eq(settlements.bookId, book.id)
        : notInGroupBook("settlements.book_id"),
    )
    .all();

  const ledger = newLedger();
  let otherCurrency = 0;
  for (const e of entries) {
    const entry = ledgerEntryOf(e, currency);
    if (entry === null) {
      otherCurrency++;
      continue;
    }
    bookEntry(ledger, entry, shares.get(e.id) ?? [], payers.get(e.id));
  }
  for (const p of payments) {
    const amountMinor = paymentIn(p, currency);
    if (amountMinor === null) {
      otherCurrency++;
      continue;
    }
    bookSettlement(ledger, {
      fromUserId: (p.fromParticipantId ?? p.fromUserId) as string,
      toUserId: (p.toParticipantId ?? p.toUserId) as string,
      amountMinor,
    });
  }

  const involved = (id: string) =>
    ledger.paid.has(id) ||
    ledger.share.has(id) ||
    ledger.sent.has(id) ||
    ledger.received.has(id);
  const rows = personBalances(ledger, partiesOf(roster, involved));
  const nameOf = new Map(rows.map((p) => [p.userId, p.userName]));
  const transfers = settle(rows);
  const view: CostBalances = {
    book: book ? { id: book.id, name: book.name } : null,
    currency,
    otherCurrencyCount: otherCurrency,
    unassignedPayerCount: ledger.unassigned,
    crossBookSettlements: book ? crossBookSettlements(ctx, currency) : null,
    people: legacyPeople(rows),
    suggestedPayments: roster.group
      ? []
      : transfers.map((t) => ({
          fromUserId: t.fromUserId,
          fromName: nameOf.get(t.fromUserId) ?? null,
          toUserId: t.toUserId,
          toName: nameOf.get(t.toUserId) ?? null,
          amountMinor: t.amountMinor,
        })),
    group: roster.group,
    parties: partyRows(rows),
    suggestedTransfers: transferRows(transfers, rows),
  };
  return viewer ? withRecordRights(view, viewer) : view;
}

/** Says on each suggested payment whether `viewer` may record it: the receiver, any member for an outside receiver, an administrator. */
function withRecordRights(
  view: CostBalances,
  viewer: PaymentCaller,
): CostBalances {
  return {
    ...view,
    suggestedPayments: view.suggestedPayments.map((p) => ({
      ...p,
      canRecord: mayRecordPayment(viewer, { id: p.toUserId, outside: false }),
    })),
    suggestedTransfers: view.suggestedTransfers?.map((t) => ({
      ...t,
      canRecord: mayRecordPayment(viewer, {
        id: (t.toParticipantId ?? t.toUserId) as string,
        outside: t.toOutside,
      }),
    })),
  };
}

export const DASHBOARD_PAYMENTS = 3;

/**
 * The caller's place in the running balance across all books, for the dashboard. It is `costBalances` read once (four
 * queries, however many entries there are) and cut down, so it cannot disagree with the balance page.
 */
export function dashboardBalances(
  ctx: Db,
  userId: string,
  role?: UserRole,
): DashboardBalances {
  const all = costBalances(
    ctx,
    {},
    role === undefined ? undefined : { id: userId, role },
  );
  return {
    currency: all.currency,
    myBalanceMinor:
      all.people.find((p) => p.userId === userId)?.balanceMinor ?? 0,
    hasActivity: all.people.some(
      (p) =>
        p.paidMinor !== 0 ||
        p.shareMinor !== 0 ||
        p.sentMinor !== 0 ||
        p.receivedMinor !== 0,
    ),
    suggestedPayments: all.suggestedPayments.slice(0, DASHBOARD_PAYMENTS),
    suggestedPaymentCount: all.suggestedPayments.length,
  };
}
