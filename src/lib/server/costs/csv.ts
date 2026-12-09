import { and, asc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { householdAmount } from "#lib/costs/exchange.ts";
import {
  compareIds,
  currencyExponent,
  minor,
  toDecimalString,
} from "#lib/money.ts";
import {
  assets,
  costBookParticipants,
  costBooks,
  costEntries,
  costEntryPayers,
  defects,
  rooms,
  users,
} from "#lib/server/db.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { getCostBookRow } from "./books";
import { payerColumns } from "./payers";
import { hasTag, yearRange } from "./costs";
import { getCostTagRow, tagsOfEntries } from "./tags";

export const CSV_BOM = "﻿";
export const CSV_SEPARATOR = ";";
export const CSV_EOL = "\r\n";

export const CSV_COLUMNS = [
  "date",
  "title",
  "amount",
  "currency",
  "category",
  "payee",
  "paid_by",
  "split",
  "counts_as_expense",
  "deductible",
  "asset",
  "room",
  "defect",
  "notes",
  "source",
  "id",
  // Columns are only ever added at the end, so a spreadsheet or script built on the earlier ones keeps working.
  "book",
  "tags",
  // What the entry comes to in the household currency and the rate that got it there (empty without a conversion); and
  // who paid what when it is not one household member who paid all of it.
  "exchange_rate",
  "amount_household",
  "payers",
] as const;

/**
 * One CSV cell. Text that a spreadsheet would read as a formula (it starts
 * with `=`, `+`, `-`, `@`, a tab or a carriage return) gets an apostrophe in
 * front, so a payee or title that came from outside can never run anything.
 * Fields with the separator, quotes or line breaks are quoted.
 */
export function csvField(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A plain decimal with a point and no thousands separator: `-12.50`, `1949.75`, `100` for yen. */
export function csvAmount(amountMinor: number, currency: string): string {
  return toDecimalString(minor(amountMinor), currencyExponent(currency));
}

/** What the entry comes to in the household currency, as a plain decimal; empty when it is in another currency without a conversion. */
function csvHouseholdAmount(
  c: typeof costEntries.$inferSelect,
  household: string,
): string {
  const amount = householdAmount(c, household);
  return amount === null ? "" : csvAmount(amount, household);
}

const payer = alias(users, "payer");

/**
 * The entries of a year (of one book with `bookId`, of one tag with `tagId`), oldest first, as a CSV text with byte order
 * mark, semicolons and CRLF. A `bookId` or `tagId` that names nothing is a 404. The `tags` cell lists the entry's tag
 * names by name, separated by a comma and a space.
 */
export function costsCsv(
  ctx: Pick<ServiceContext, "db">,
  year: number,
  filter: { bookId?: string; tagId?: string } = {},
): string {
  if (filter.bookId) getCostBookRow(ctx, filter.bookId);
  if (filter.tagId) getCostTagRow(ctx, filter.tagId);
  const { from, to } = yearRange(year);
  const { currency: household } = getHousehold(ctx);
  const scope = and(
    sql`${costEntries.date} >= ${from}`,
    sql`${costEntries.date} <= ${to}`,
    filter.bookId ? eq(costEntries.bookId, filter.bookId) : undefined,
    filter.tagId ? hasTag(filter.tagId) : undefined,
  );
  const rows = ctx.db
    .select({
      cost: costEntries,
      bookName: costBooks.name,
      assetName: assets.name,
      roomName: rooms.name,
      defectNumber: defects.number,
      defectTitle: defects.title,
      paidByName: sql<
        string | null
      >`coalesce(${payer.displayName}, ${payer.username})`,
    })
    .from(costEntries)
    .innerJoin(costBooks, eq(costBooks.id, costEntries.bookId))
    .leftJoin(assets, eq(assets.id, costEntries.assetId))
    .leftJoin(rooms, eq(rooms.id, costEntries.roomId))
    .leftJoin(defects, eq(defects.id, costEntries.defectId))
    .leftJoin(payer, eq(payer.id, costEntries.paidByUserId))
    .where(scope)
    .orderBy(
      asc(costEntries.date),
      asc(costEntries.createdAt),
      asc(sql`${costEntries}.rowid`),
    )
    .all();
  const tags = tagsOfEntries(
    ctx.db,
    rows.map((r) => r.cost.id),
  );
  // Who paid what, for the entries that have payer rows (several people, or somebody outside the household).
  const payers = new Map<string, { id: string; text: string }[]>();
  const payerName = sql<
    string | null
  >`coalesce(${users.displayName}, ${users.username}, ${costBookParticipants.name})`;
  for (const p of ctx.db
    .select({
      ...payerColumns,
      name: payerName,
      entryAmountMinor: costEntries.amountMinor,
      currency: costEntries.currency,
    })
    .from(costEntryPayers)
    .innerJoin(costEntries, eq(costEntries.id, costEntryPayers.entryId))
    .leftJoin(users, eq(users.id, costEntryPayers.userId))
    .leftJoin(
      costBookParticipants,
      eq(costBookParticipants.id, costEntryPayers.participantId),
    )
    .where(scope)
    .all()) {
    const signed = p.entryAmountMinor < 0 ? -p.amountMinor : p.amountMinor;
    const list = payers.get(p.entryId) ?? [];
    list.push({
      id: (p.participantId ?? p.userId) as string,
      text: `${p.name ?? ""} ${csvAmount(signed, p.currency)}`.trim(),
    });
    payers.set(p.entryId, list);
  }
  const lines = [CSV_COLUMNS.join(CSV_SEPARATOR)];
  for (const r of rows) {
    const c = r.cost;
    lines.push(
      [
        c.date,
        csvField(c.title),
        csvAmount(c.amountMinor, c.currency),
        c.currency,
        c.category,
        csvField(c.payee),
        csvField(r.paidByName),
        c.splitMode,
        c.countsAsExpense ? "true" : "false",
        c.deductible,
        csvField(r.assetName),
        csvField(r.roomName),
        csvField(
          r.defectNumber === null
            ? null
            : `#${r.defectNumber} ${r.defectTitle}`,
        ),
        csvField(c.notes),
        c.source,
        c.id,
        csvField(r.bookName),
        csvField((tags.get(c.id) ?? []).map((t) => t.name).join(", ") || null),
        c.exchangeRate ?? "",
        csvHouseholdAmount(c, household),
        csvField(
          (payers.get(c.id) ?? [])
            .sort((a, b) => compareIds(a.id, b.id))
            .map((p) => p.text)
            .join(", ") || null,
        ),
      ].join(CSV_SEPARATOR),
    );
  }
  return CSV_BOM + lines.join(CSV_EOL) + CSV_EOL;
}
