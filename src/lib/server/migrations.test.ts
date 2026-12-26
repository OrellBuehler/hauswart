import { Database } from "bun:sqlite";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase, openDatabase, type DB } from "./db";
import { MIGRATIONS_WITH_FOREIGN_KEYS } from "./migrator";

const FOLDER = join(process.cwd(), "drizzle");

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}
const journal = (): Journal =>
  JSON.parse(readFileSync(join(FOLDER, "meta", "_journal.json"), "utf8"));

describe("migrations", () => {
  const cleanup: (() => void)[] = [];
  afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

  it("are numbered without gaps, and every journal entry has its file and snapshot", () => {
    const { entries } = journal();
    expect(entries.map((e) => e.idx)).toEqual(entries.map((_, i) => i));
    for (const { idx, tag } of entries) {
      expect(tag.startsWith(String(idx).padStart(4, "0") + "_"), tag).toBe(
        true,
      );
    }
    const files = readdirSync(FOLDER)
      .filter((f) => f.endsWith(".sql"))
      .map((f) => f.replace(/\.sql$/, ""))
      .sort();
    expect(files).toEqual(entries.map((e) => e.tag).sort());
    const snapshots = readdirSync(join(FOLDER, "meta"))
      .filter((f) => f.endsWith("_snapshot.json"))
      .map((f) => f.slice(0, 4))
      .sort();
    expect(snapshots).toEqual(
      entries.map((e) => String(e.idx).padStart(4, "0")).sort(),
    );
  });

  it("are dated in the order they are numbered, strictly", () => {
    // The migrator applies whatever is newer than the newest applied migration's date, so a date that does not rise
    // would be skipped on every database that has the migration before it.
    const { entries } = journal();
    for (const [i, entry] of entries.entries()) {
      if (i === 0) continue;
      expect(
        entry.when,
        `${entry.tag} must be dated after ${entries[i - 1]!.tag}`,
      ).toBeGreaterThan(entries[i - 1]!.when);
    }
  });

  /** A folder of migrations of our own, `files` being tag -> SQL, in the order given. */
  function folderOf(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "hauswart-synthetic-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "meta"));
    const entries = Object.keys(files).map((tag, idx) => ({
      idx,
      version: "6",
      when: 1_700_000_000_000 + idx * 1000,
      tag,
      breakpoints: true,
    }));
    for (const [tag, text] of Object.entries(files)) {
      writeFileSync(join(dir, `${tag}.sql`), text);
    }
    writeFileSync(
      join(dir, "meta", "_journal.json"),
      JSON.stringify({ version: "7", dialect: "sqlite", entries }),
    );
    return dir;
  }

  /** A fresh database, opened as the app opens it (foreign keys on). */
  function emptyDatabase(): DB {
    const dir = mkdtempSync(join(tmpdir(), "hauswart-migrations-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const db = openDatabase(join(dir, "empty.db"));
    cleanup.push(() => db.$client.close());
    return db;
  }

  /** A database as an earlier version left it: only the migrations up to `lastTag` applied. */
  function databaseAt(lastTag: string): DB {
    const { entries } = journal();
    const last = entries.findIndex((e) => e.tag === lastTag);
    expect(last).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), "hauswart-migrations-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "meta"));
    for (const { tag } of entries.slice(0, last + 1)) {
      copyFileSync(join(FOLDER, `${tag}.sql`), join(dir, `${tag}.sql`));
    }
    writeFileSync(
      join(dir, "meta", "_journal.json"),
      JSON.stringify({ ...journal(), entries: entries.slice(0, last + 1) }),
    );
    const db = openDatabase(join(dir, "old.db"));
    cleanup.push(() => db.$client.close());
    migrate(db, { migrationsFolder: dir });
    return db;
  }

  const rows = (db: DB, sql: string, ...params: unknown[]) =>
    db.$client.query(sql).all(...(params as never[])) as Record<
      string,
      unknown
    >[];

  it("bring a database of the last release up to date and keep its data", () => {
    // 0014 is where version 0.3.1 stopped.
    const db = databaseAt("0014_cost_document_link_cleanup");
    expect(
      rows(db, "select name from sqlite_master where name = 'vehicle_details'"),
    ).toEqual([]);
    db.$client.exec(`
      insert into assets (id, kind, name, slug, qr_slug) values ('a1', 'device', 'Backofen', 'backofen', 'aaaaaaaaaa');
      insert into service_log (id, asset_id, date, kind, title) values ('s1', 'a1', '2026-01-02', 'maintenance', 'Entkalkt');
      insert into comments (id, entity_type, entity_id, body_md) values ('c1', 'asset', 'a1', 'Notiz');
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x');
      insert into cost_entries (id, date, title, amount_minor, currency, category, paid_by_user_id, split_mode, created_by)
        values ('k1', '2026-01-05', 'Dachrinne', 10001, 'CHF', 'maintenance', 'u1', 'ownership', 'u1');
      insert into cost_entry_shares (entry_id, user_id, share_bps) values ('k1', 'u1', 7000), ('k1', 'u2', 3000);
    `);

    migrateDatabase(db);

    const tables = rows(
      db,
      "select name from sqlite_master where type = 'table'",
    ).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "vehicle_details",
        "odometer_readings",
        "insurance_policies",
        "insurance_policy_assets",
        "asset_notes",
        "tire_sets",
        "tire_set_events",
        "fuel_logs",
        "appointments",
        "calendar_targets",
        "calendar_links",
        "ai_tasks",
        "cost_tags",
        "cost_entry_tags",
        "cost_budgets",
        "cost_recurrences",
      ]),
    );
    expect(
      rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(journal().entries.length);
    expect(
      rows(
        db,
        "select title, review_needed, reviewed_at, reviewed_by_user_id from cost_entries",
      ),
    ).toEqual([
      {
        title: "Dachrinne",
        review_needed: 0,
        reviewed_at: null,
        reviewed_by_user_id: null,
      },
    ]);
    expect(rows(db, "select title, odometer from service_log")).toEqual([
      { title: "Entkalkt", odometer: null },
    ]);
    expect(rows(db, "select name from assets")).toEqual([{ name: "Backofen" }]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);

    // The cost entry of the old database is in the book "Wohnung", with its shares as they were.
    expect(
      rows(
        db,
        "select e.title, e.amount_minor, b.name, b.tax_relevant from cost_entries e join cost_books b on b.id = e.book_id",
      ),
    ).toEqual([
      {
        title: "Dachrinne",
        amount_minor: 10001,
        name: "Wohnung",
        tax_relevant: 1,
      },
    ]);
    expect(
      rows(
        db,
        "select user_id, share_bps from cost_entry_shares order by user_id",
      ),
    ).toEqual([
      { user_id: "u1", share_bps: 7000 },
      { user_id: "u2", share_bps: 3000 },
    ]);

    // The search triggers of the old and the new migrations work side by side.
    const find = (q: string) =>
      rows(
        db,
        "select ref from search_fts where search_fts match ? and kind = 'asset'",
        q,
      ).map((r) => r.ref);
    expect(find('"backofen"*')).toEqual(["a1"]);
    db.$client.exec("update assets set name = 'Dampfgarer' where id = 'a1'");
    expect(find('"backofen"*')).toEqual([]);
    expect(find('"dampfgarer"*')).toEqual(["a1"]);
    db.$client.exec(
      "insert into assets (id, kind, name, slug, qr_slug) values ('v1', 'vehicle', 'Auto', 'auto', 'bbbbbbbbbb')",
    );
    db.$client.exec(
      "insert into vehicle_details (asset_id, plate) values ('v1', 'ZH 000000')",
    );
    expect(find('"zh000000"*')).toEqual(["v1"]);
    db.$client.exec("update assets set name = 'Zweitauto' where id = 'v1'");
    expect(find('"zh000000"*')).toEqual(["v1"]);
    db.$client.exec(
      "insert into insurance_policies (id, title, premium_minor, currency, start_date) values ('p1', 'Hausrat', 100, 'CHF', '2026-01-01')",
    );
    expect(
      rows(db, "select ref from search_fts where kind = 'insurance_policy'"),
    ).toEqual([{ ref: "p1" }]);
    db.$client.exec(
      "insert into appointments (id, title, location, all_day, start_date, end_date) values ('ap1', 'Kaminfeger', 'Keller', 1, '2026-01-02', '2026-01-02')",
    );
    db.$client.exec(
      "insert into comments (id, entity_type, entity_id, body_md) values ('c2', 'appointment', 'ap1', 'Schlüssel')",
    );
    expect(
      rows(db, "select ref from search_fts where kind = 'appointment'"),
    ).toEqual([{ ref: "ap1" }]);
    db.$client.exec("delete from appointments where id = 'ap1'");
    expect(
      rows(db, "select ref from search_fts where kind = 'appointment'"),
    ).toEqual([]);
    expect(
      rows(db, "select id from comments where entity_type = 'appointment'"),
    ).toEqual([]);
    expect(rows(db, "select id from comments")).toEqual([{ id: "c1" }]);
  });

  it("add the calendar targets: one target per calendar, one link per item, links gone with their target, and the name of the calendar", () => {
    const db = databaseAt("0014_cost_document_link_cleanup");
    migrateDatabase(db);
    db.$client.exec(`
      insert into connections (id, kind, base_url, token_enc) values ('k1', 'homeassistant', 'https://ha.example.org', 'x');
      insert into calendar_targets (id, connection_id, provider, remote_calendar_id, name, level, config_json)
        values ('t1', 'k1', 'homeassistant', 'calendar.example_one', 'Eins', 'household', '{}');
      insert into calendar_links (id, target_id, kind, item_id, instance_key, ref, content_hash)
        values ('l1', 't1', 'appointments', 'ap1', '', 'appointment-ap1', 'h1');
    `);
    expect(
      rows(db, "select remote_name from calendar_targets where id = 't1'"),
    ).toEqual([{ remote_name: null }]);
    db.$client.exec(
      "update calendar_targets set remote_name = 'Haushalt' where id = 't1'",
    );
    expect(rows(db, "select remote_name from calendar_targets")).toEqual([
      { remote_name: "Haushalt" },
    ]);

    // A calendar has one target, whoever's connection reaches it.
    expect(() =>
      db.$client.exec(
        "insert into calendar_targets (id, connection_id, provider, remote_calendar_id, name, level, config_json) values ('t2', 'k1', 'homeassistant', 'calendar.example_one', 'Zwei', 'household', '{}')",
      ),
    ).toThrow(/UNIQUE/);
    // An item has one link per target, and the same item may be linked in another target.
    expect(() =>
      db.$client.exec(
        "insert into calendar_links (id, target_id, kind, item_id, instance_key, ref, content_hash) values ('l2', 't1', 'appointments', 'ap1', '', 'appointment-ap1', 'h2')",
      ),
    ).toThrow(/UNIQUE/);
    db.$client.exec(`
      insert into calendar_targets (id, connection_id, provider, remote_calendar_id, name, level, config_json)
        values ('t3', 'k1', 'homeassistant', 'calendar.example_two', 'Drei', 'household', '{}');
      insert into calendar_links (id, target_id, kind, item_id, instance_key, ref, content_hash)
        values ('l3', 't3', 'appointments', 'ap1', '', 'appointment-ap1', 'h3');
    `);
    // A household target has no owner, a personal one has.
    db.$client.exec(
      "insert into users (id, username, password_hash) values ('u1', 'anna', 'x')",
    );
    expect(() =>
      db.$client.exec(
        "insert into calendar_targets (id, connection_id, provider, remote_calendar_id, name, level, user_id, config_json) values ('t4', 'k1', 'homeassistant', 'calendar.example_three', 'Vier', 'household', 'u1', '{}')",
      ),
    ).toThrow(/CHECK/);
    expect(() =>
      db.$client.exec(
        "insert into calendar_targets (id, connection_id, provider, remote_calendar_id, name, level, config_json) values ('t5', 'k1', 'homeassistant', 'calendar.example_four', 'Fünf', 'user', '{}')",
      ),
    ).toThrow(/CHECK/);

    db.$client.exec("delete from calendar_targets where id = 't1'");
    expect(rows(db, "select id from calendar_links")).toEqual([{ id: "l3" }]);
    db.$client.exec("delete from connections where id = 'k1'");
    expect(rows(db, "select id from calendar_targets")).toEqual([]);
    expect(rows(db, "select id from calendar_links")).toEqual([]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("put every cost entry into the book Wohnung and keep what hangs off the entries", () => {
    const db = databaseAt("0025_calendar_target_remote_name");
    db.$client.exec(`
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x'), ('u3', 'carl', 'x');
      insert into assets (id, kind, name, slug, qr_slug) values ('v1', 'vehicle', 'Auto', 'auto', 'cccccccccc');
      insert into cost_entries (id, date, title, amount_minor, currency, category, paid_by_user_id, split_mode, counts_as_expense, deductible, source, payee, notes, created_by, created_at, updated_at, asset_id)
        values ('k1', '2026-01-05', 'Dachrinne', 10001, 'CHF', 'maintenance', 'u1', 'ownership', 1, 'maintenance', 'manual', 'Beispiel AG', 'Notiz', 'u1', 1767600000000, 1767600001000, null),
               ('k2', '2026-02-01', 'Tanken', 7050, 'CHF', 'fuel', 'u2', 'equal', 1, 'unknown', 'manual', null, null, 'u2', 1769900000000, 1769900001000, 'v1'),
               ('k3', '2026-03-01', 'Hypothek', 200000, 'EUR', 'mortgage_principal', null, 'none', 0, 'unknown', 'finance_transaction', null, null, null, 1772300000000, 1772300001000, null);
      update cost_entries set provider_ref = 'tx-1', provider_url = 'https://finance.example.org/t/1', provider_link_id = 'l-1', link_synced_at = 1772300002000 where id = 'k3';
      insert into cost_entry_shares (entry_id, user_id, share_bps) values ('k1', 'u1', 7000), ('k1', 'u2', 3000), ('k2', 'u2', 3334), ('k2', 'u1', 3333), ('k2', 'u3', 3333);
      insert into fuel_logs (id, asset_id, date, odometer, quantity, amount_minor, currency, cost_entry_id)
        values ('f1', 'v1', '2026-02-01', 1000, 40, 7050, 'CHF', 'k2'), ('f2', 'v1', '2026-02-02', 1500, 5, 0, 'CHF', null);
      insert into comments (id, entity_type, entity_id, body_md) values ('m1', 'cost', 'k1', 'Rechnung da'), ('m2', 'cost', 'k2', 'Quittung');
      insert into document_links (id, provider, external_id, owner_type, owner_id, role) values ('d1', 'paperless', 7, 'cost', 'k1', 'receipt'), ('d2', 'paperless', 8, 'cost', 'k2', 'receipt');
    `);
    const before = rows(db, "select * from cost_entries order by id");

    migrateDatabase(db);

    // The default books, editable like any other.
    expect(
      rows(
        db,
        "select name, slug, icon, default_split_mode, tax_relevant, archived_at, sort_order from cost_books order by sort_order",
      ),
    ).toEqual([
      {
        name: "Wohnung",
        slug: "wohnung",
        icon: "house",
        default_split_mode: "ownership",
        tax_relevant: 1,
        archived_at: null,
        sort_order: 0,
      },
      {
        name: "Haushalt",
        slug: "haushalt",
        icon: "shopping-basket",
        default_split_mode: "equal",
        tax_relevant: 0,
        archived_at: null,
        sort_order: 1,
      },
      {
        name: "Auto",
        slug: "auto",
        icon: "car",
        default_split_mode: "equal",
        tax_relevant: 0,
        archived_at: null,
        sort_order: 2,
      },
    ]);
    const ids = rows(db, "select id from cost_books").map(
      (r) => r.id as string,
    );
    for (const id of ids) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    expect(new Set(ids).size).toBe(3);

    // Every entry is in Wohnung and nothing else about it changed.
    const wohnung = rows(
      db,
      "select id from cost_books where slug = 'wohnung'",
    )[0].id;
    const after = rows(db, "select * from cost_entries order by id");
    expect(after.map((r) => r.book_id)).toEqual([wohnung, wohnung, wohnung]);
    // Columns later migrations added start unset (0028: the review flag; 0029: the idempotency key and the receipt task; 0030: the recurrence; 0035: the frozen conversion).
    expect(
      after.map(
        ({
          book_id: _book,
          review_needed: unflagged,
          reviewed_at: reviewedAt,
          reviewed_by_user_id: reviewedBy,
          idempotency_key: key,
          ai_task_id: task,
          recurrence_id: recurrence,
          recurrence_date: occurrence,
          exchange_rate: rate,
          base_amount_minor: converted,
          base_currency: convertedCurrency,
          ...rest
        }) => ({
          unflagged,
          reviewedAt,
          reviewedBy,
          key,
          task,
          recurrence,
          occurrence,
          conversion: [rate, converted, convertedCurrency],
          rest,
        }),
      ),
    ).toEqual(
      before.map((rest) => ({
        unflagged: 0,
        reviewedAt: null,
        reviewedBy: null,
        key: null,
        task: null,
        recurrence: null,
        occurrence: null,
        conversion: [null, null, null],
        rest,
      })),
    );

    // The frozen shares, the fuel log links, the comments and the document links are all still there; the exact
    // amounts 0031 added are unset, so the shares split by their basis points as before.
    expect(
      rows(
        db,
        "select entry_id, user_id, share_bps, share_minor from cost_entry_shares order by entry_id, user_id",
      ),
    ).toEqual([
      { entry_id: "k1", user_id: "u1", share_bps: 7000, share_minor: null },
      { entry_id: "k1", user_id: "u2", share_bps: 3000, share_minor: null },
      { entry_id: "k2", user_id: "u1", share_bps: 3333, share_minor: null },
      { entry_id: "k2", user_id: "u2", share_bps: 3334, share_minor: null },
      { entry_id: "k2", user_id: "u3", share_bps: 3333, share_minor: null },
    ]);
    expect(
      rows(db, "select id, cost_entry_id from fuel_logs order by id"),
    ).toEqual([
      { id: "f1", cost_entry_id: "k2" },
      { id: "f2", cost_entry_id: null },
    ]);
    expect(rows(db, "select id from comments order by id")).toHaveLength(2);
    expect(rows(db, "select id from document_links order by id")).toHaveLength(
      2,
    );
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
    expect(
      rows(
        db,
        "select name from sqlite_master where name in ('__stash_cost_entry_shares', '__stash_fuel_log_costs', '__new_cost_entries')",
      ).map((r) => r.name),
    ).toEqual([]);

    // The table is as a fresh one: its indexes and delete triggers work, the foreign keys act as before.
    expect(
      rows(
        db,
        "select name from sqlite_master where type = 'index' and tbl_name = 'cost_entries' and name like 'cost_entries_%' order by name",
      ).map((r) => r.name),
    ).toEqual([
      "cost_entries_ai_task_idx",
      "cost_entries_asset_id_idx",
      "cost_entries_book_id_idx",
      "cost_entries_category_idx",
      "cost_entries_date_idx",
      "cost_entries_defect_id_idx",
      "cost_entries_idempotency_idx",
      "cost_entries_paid_by_idx",
      "cost_entries_provider_idx",
      "cost_entries_recurrence_idx",
      "cost_entries_review_idx",
      "cost_entries_room_id_idx",
      "cost_entries_service_log_id_idx",
    ]);
    expect(() =>
      db.$client.exec(
        "insert into cost_entries (id, book_id, date, title, amount_minor, currency, category, provider_connection_id, provider_ref) values ('k9', '" +
          wohnung +
          "', '2026-03-02', 'x', 1, 'CHF', 'other', null, null)",
      ),
    ).not.toThrow();
    db.$client.exec("delete from cost_entries where id = 'k9'");
    db.$client.exec("delete from cost_entries where id = 'k2'");
    expect(rows(db, "select id from comments")).toEqual([{ id: "m1" }]);
    expect(rows(db, "select id from document_links")).toEqual([{ id: "d1" }]);
    expect(
      rows(db, "select entry_id from cost_entry_shares where entry_id = 'k2'"),
    ).toEqual([]);
    expect(
      rows(db, "select cost_entry_id from fuel_logs where id = 'f1'"),
    ).toEqual([{ cost_entry_id: null }]);

    // An entry needs a book, and a book with entries cannot be deleted.
    expect(() =>
      db.$client.exec(
        "insert into cost_entries (id, book_id, date, title, amount_minor, currency, category) values ('k8', 'missing', '2026-03-02', 'x', 1, 'CHF', 'other')",
      ),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.$client.exec(
        "insert into cost_entries (id, date, title, amount_minor, currency, category) values ('k8', '2026-03-02', 'x', 1, 'CHF', 'other')",
      ),
    ).toThrow(/NOT NULL/);
    expect(() =>
      db.$client.exec("delete from cost_books where slug = 'wohnung'"),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.$client.exec("delete from cost_books where slug = 'auto'"),
    ).not.toThrow();
  });

  it("add the receipt queue and the review flag: entries start unflagged, tasks keep their hints when book, asset or file go, and an open task needs a kind", () => {
    const db = databaseAt("0027_cost_book_default_and_settlement_keys");
    db.$client.exec(`
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x');
      insert into cost_entries (id, book_id, date, title, amount_minor, currency, category, created_by)
        values ('k1', (select id from cost_books where slug = 'wohnung'), '2026-01-05', 'Dachrinne', 10001, 'CHF', 'maintenance', 'u1');
    `);
    migrateDatabase(db);

    expect(
      rows(
        db,
        "select review_needed, reviewed_at, reviewed_by_user_id from cost_entries where id = 'k1'",
      ),
    ).toEqual([
      { review_needed: 0, reviewed_at: null, reviewed_by_user_id: null },
    ]);
    db.$client.exec(
      "update cost_entries set review_needed = 1 where id = 'k1'",
    );
    expect(
      rows(db, "select id from cost_entries where review_needed = 1"),
    ).toEqual([{ id: "k1" }]);
    // The partial index serves exactly that question.
    expect(
      JSON.stringify(
        rows(
          db,
          "explain query plan select id from cost_entries where review_needed = 1",
        ),
      ),
    ).toContain("cost_entries_review_idx");
    db.$client.exec(
      "update cost_entries set reviewed_by_user_id = 'u2', reviewed_at = 1700000000000, review_needed = 0 where id = 'k1'",
    );
    expect(() =>
      db.$client.exec(
        "update cost_entries set reviewed_by_user_id = 'nobody' where id = 'k1'",
      ),
    ).toThrow(/FOREIGN KEY/);

    db.$client.exec(`
      insert into assets (id, kind, name, slug, qr_slug) values ('a1', 'device', 'Backofen', 'backofen', 'aaaaaaaaaa');
      insert into attachments (id, sha256, path, mime, size, filename, owner_type, owner_id)
        values ('f1', 'aa', 'aa/aa', 'image/png', 10, 'beleg.png', 'ai_task', 't1');
      insert into ai_tasks (id, kind, created_by_user_id, attachment_id, book_id, asset_id, note)
        values ('t1', 'receipt', 'u1', 'f1', (select id from cost_books where slug = 'haushalt'), 'a1', 'Einkauf');
    `);
    expect(
      rows(
        db,
        "select status, result_json, completed_at, dismiss_reason from ai_tasks",
      ),
    ).toEqual([
      {
        status: "pending",
        result_json: null,
        completed_at: null,
        dismiss_reason: null,
      },
    ]);
    expect(() =>
      db.$client.exec(
        "insert into ai_tasks (id, created_by_user_id) values ('t2', 'u1')",
      ),
    ).toThrow(/NOT NULL/);
    expect(() =>
      db.$client.exec(
        "insert into ai_tasks (id, kind, attachment_id) values ('t2', 'receipt', 'nobody')",
      ),
    ).toThrow(/FOREIGN KEY/);

    // Hints and the file go quietly: the task stays, without them.
    db.$client.exec("delete from assets where id = 'a1'");
    db.$client.exec("delete from attachments where id = 'f1'");
    db.$client.exec("delete from cost_books where slug = 'haushalt'");
    expect(
      rows(db, "select id, attachment_id, book_id, asset_id from ai_tasks"),
    ).toEqual([
      { id: "t1", attachment_id: null, book_id: null, asset_id: null },
    ]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("add the request keys, the receipt task of an entry, the closer and the lease of a task: old rows stay as they were, a key is unique per person, and what points at a task or person lets go quietly", () => {
    const db = databaseAt("0028_ai_tasks_cost_review");
    db.$client.exec(`
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x');
      insert into cost_entries (id, book_id, date, title, amount_minor, currency, category, created_by, review_needed)
        values ('k1', (select id from cost_books where slug = 'wohnung'), '2026-01-05', 'Dachrinne', 10001, 'CHF', 'maintenance', 'u1', 1);
      insert into ai_tasks (id, kind, status, created_by_user_id, completed_at, completed_via)
        values ('t1', 'receipt', 'done', 'u1', 1700000000000, 'mcp'), ('t2', 'receipt', 'pending', 'u2', null, null);
    `);
    migrateDatabase(db);

    // What was there is untouched, and the new columns start unset.
    expect(
      rows(
        db,
        "select id, idempotency_key, ai_task_id, review_needed from cost_entries",
      ),
    ).toEqual([
      { id: "k1", idempotency_key: null, ai_task_id: null, review_needed: 1 },
    ]);
    expect(
      rows(
        db,
        `select id, status, completed_via, completed_by_user_id, idempotency_key, idempotency_digest, claimed_by_user_id, claimed_at
           from ai_tasks order by id`,
      ),
    ).toEqual([
      {
        id: "t1",
        status: "done",
        completed_via: "mcp",
        completed_by_user_id: null,
        idempotency_key: null,
        idempotency_digest: null,
        claimed_by_user_id: null,
        claimed_at: null,
      },
      {
        id: "t2",
        status: "pending",
        completed_via: null,
        completed_by_user_id: null,
        idempotency_key: null,
        idempotency_digest: null,
        claimed_by_user_id: null,
        claimed_at: null,
      },
    ]);

    // A key is unique per person who made the row; no key, or another person's, is free.
    const entry = (id: string, by: string, key: string | null) =>
      db.$client.exec(
        `insert into cost_entries (id, book_id, date, title, amount_minor, currency, category, created_by, idempotency_key)
           values ('${id}', (select id from cost_books where slug = 'haushalt'), '2026-02-01', 'Einkauf', 2340, 'CHF', 'groceries', '${by}', ${key === null ? "null" : `'${key}'`})`,
      );
    entry("k2", "u1", "retry-key-0001");
    expect(() => entry("k3", "u1", "retry-key-0001")).toThrow(/UNIQUE/);
    entry("k3", "u2", "retry-key-0001");
    entry("k4", "u1", null);
    entry("k5", "u1", null);
    db.$client.exec("delete from cost_entries where id = 'k2'");
    entry("k2", "u1", "retry-key-0001");
    expect(
      JSON.stringify(
        rows(
          db,
          "explain query plan select id from cost_entries where created_by = 'u1' and idempotency_key = 'retry-key-0001'",
        ),
      ),
    ).toContain("cost_entries_idempotency_idx");

    const task = (id: string, by: string, key: string | null) =>
      db.$client.exec(
        `insert into ai_tasks (id, kind, created_by_user_id, idempotency_key) values ('${id}', 'receipt', '${by}', ${key === null ? "null" : `'${key}'`})`,
      );
    task("t3", "u1", "retry-key-0002");
    expect(() => task("t4", "u1", "retry-key-0002")).toThrow(/UNIQUE/);
    task("t4", "u2", "retry-key-0002");
    task("t5", "u1", null);
    task("t6", "u1", null);
    db.$client.exec("delete from ai_tasks where id = 't3'");
    task("t3", "u1", "retry-key-0002");

    // An entry points at the task it was booked for; the task going leaves the entry, unlinked.
    db.$client.exec(
      "update cost_entries set ai_task_id = 't2' where id = 'k4'",
    );
    expect(
      JSON.stringify(
        rows(
          db,
          "explain query plan select id from cost_entries where ai_task_id = 't2'",
        ),
      ),
    ).toContain("cost_entries_ai_task_idx");
    expect(() =>
      db.$client.exec(
        "update cost_entries set ai_task_id = 'nobody' where id = 'k5'",
      ),
    ).toThrow(/FOREIGN KEY/);
    db.$client.exec("delete from ai_tasks where id = 't2'");
    expect(
      rows(db, "select ai_task_id from cost_entries where id = 'k4'"),
    ).toEqual([{ ai_task_id: null }]);

    // Who closed a task and who opened it last let go when the person does.
    db.$client.exec(
      "update ai_tasks set completed_by_user_id = 'u2', claimed_by_user_id = 'u2', claimed_at = 1700000000000 where id = 't1'",
    );
    expect(() =>
      db.$client.exec(
        "update ai_tasks set completed_by_user_id = 'nobody' where id = 't1'",
      ),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.$client.exec(
        "update ai_tasks set claimed_by_user_id = 'nobody' where id = 't1'",
      ),
    ).toThrow(/FOREIGN KEY/);
    db.$client.exec(
      "update cost_entries set created_by = null where created_by = 'u2'",
    );
    db.$client.exec(
      "update ai_tasks set created_by_user_id = null where created_by_user_id = 'u2'",
    );
    db.$client.exec("delete from users where id = 'u2'");
    expect(
      rows(
        db,
        "select completed_by_user_id, claimed_by_user_id, claimed_at from ai_tasks where id = 't1'",
      ),
    ).toEqual([
      {
        completed_by_user_id: null,
        claimed_by_user_id: null,
        claimed_at: 1700000000000,
      },
    ]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("add cost tags, budgets and recurring costs: entries stay as they were, a tag name is unique whatever the case, budgets need a book or a category, and what points at a book, tag or recurrence behaves", () => {
    const db = databaseAt("0029_receipt_queue_keys_bookings_claims");
    db.$client.exec(`
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x');
      insert into assets (id, kind, name, slug, qr_slug) values ('a1', 'device', 'Backofen', 'backofen', 'aaaaaaaaaa');
      insert into cost_entries (id, book_id, date, title, amount_minor, currency, category, created_by)
        values ('k1', (select id from cost_books where slug = 'wohnung'), '2026-01-05', 'Dachrinne', 10001, 'CHF', 'maintenance', 'u1');
    `);
    migrateDatabase(db);

    expect(
      rows(db, "select id, recurrence_id, recurrence_date from cost_entries"),
    ).toEqual([{ id: "k1", recurrence_id: null, recurrence_date: null }]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);

    // Tags: unique without regard to case, a colour that defaults, links gone with the entry or the tag.
    db.$client.exec(
      "insert into cost_tags (id, name) values ('t1', 'Ferien'), ('t2', 'Steuern')",
    );
    expect(rows(db, "select color from cost_tags where id = 't1'")).toEqual([
      { color: "gray" },
    ]);
    expect(() =>
      db.$client.exec(
        "insert into cost_tags (id, name) values ('t3', 'FERIEN')",
      ),
    ).toThrow(/UNIQUE/);
    db.$client.exec(
      "insert into cost_entry_tags (entry_id, tag_id) values ('k1', 't1'), ('k1', 't2')",
    );
    expect(() =>
      db.$client.exec(
        "insert into cost_entry_tags (entry_id, tag_id) values ('k1', 't1')",
      ),
    ).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() =>
      db.$client.exec(
        "insert into cost_entry_tags (entry_id, tag_id) values ('k1', 'missing')",
      ),
    ).toThrow(/FOREIGN KEY/);
    expect(
      JSON.stringify(
        rows(
          db,
          "explain query plan select entry_id from cost_entry_tags where tag_id = 't1'",
        ),
      ),
    ).toContain("cost_entry_tags_tag_id_idx");
    db.$client.exec("delete from cost_tags where id = 't2'");
    expect(
      rows(db, "select tag_id from cost_entry_tags order by tag_id"),
    ).toEqual([{ tag_id: "t1" }]);
    db.$client.exec("delete from cost_entries where id = 'k1'");
    expect(rows(db, "select * from cost_entry_tags")).toEqual([]);

    // Budgets: a book or a category, a positive amount, one per scope and period, gone with the book.
    db.$client.exec(
      "insert into cost_books (id, name, slug) values ('b1', 'Ferien', 'ferien')",
    );
    const budget = (
      id: string,
      book: string | null,
      category: string | null,
      period = "month",
      amount = 50000,
    ) =>
      db.$client
        .query(
          "insert into cost_budgets (id, book_id, category, period, amount_minor, currency) values (?, ?, ?, ?, ?, 'CHF')",
        )
        .run(id, book as never, category as never, period, amount);
    budget("g1", "b1", null);
    budget("g2", "b1", null, "year");
    budget("g3", null, "groceries");
    budget("g4", "b1", "groceries");
    expect(() => budget("g5", "b1", null)).toThrow(/UNIQUE/);
    expect(() => budget("g5", null, "groceries")).toThrow(/UNIQUE/);
    expect(() => budget("g5", "b1", "groceries")).toThrow(/UNIQUE/);
    expect(() => budget("g5", null, null)).toThrow(/CHECK/);
    expect(() => budget("g5", "b1", "dining", "month", 0)).toThrow(/CHECK/);
    expect(() => budget("g5", "b1", "dining", "month", -1)).toThrow(/CHECK/);
    expect(() => budget("g5", "missing", null)).toThrow(/FOREIGN KEY/);
    db.$client.exec("delete from cost_books where id = 'b1'");
    expect(rows(db, "select id from cost_budgets")).toEqual([{ id: "g3" }]);
    expect(rows(db, "select active from cost_budgets where id = 'g3'")).toEqual(
      [{ active: 1 }],
    );

    // Recurring costs: a book that has one cannot be deleted; the asset and the people let go quietly.
    db.$client.exec(
      "insert into cost_books (id, name, slug) values ('b2', 'Wohnen', 'wohnen')",
    );
    const recurrence = (id: string, over: Record<string, unknown> = {}) => {
      const v = {
        book_id: "b2",
        interval: 1,
        day_of_month: 1,
        ...over,
      };
      db.$client
        .query(
          `insert into cost_recurrences (id, book_id, title, amount_minor, currency, category, asset_id, paid_by_user_id, created_by, frequency, interval, day_of_month, start_date, next_date)
             values (?, ?, 'Miete', 150000, 'CHF', 'other', 'a1', 'u2', 'u2', 'monthly', ?, ?, '2026-01-01', '2026-01-01')`,
        )
        .run(
          id,
          v.book_id as string,
          v.interval as number,
          v.day_of_month as number,
        );
    };
    recurrence("r1");
    expect(
      rows(
        db,
        "select split_mode, tag_ids_json, counts_as_expense, deductible, active, last_error from cost_recurrences",
      ),
    ).toEqual([
      {
        split_mode: "ownership",
        tag_ids_json: "[]",
        counts_as_expense: 1,
        deductible: "unknown",
        active: 1,
        last_error: null,
      },
    ]);
    expect(() => recurrence("r2", { day_of_month: 0 })).toThrow(/CHECK/);
    expect(() => recurrence("r2", { day_of_month: 32 })).toThrow(/CHECK/);
    expect(() => recurrence("r2", { interval: 0 })).toThrow(/CHECK/);
    expect(() => recurrence("r2", { interval: 13 })).toThrow(/CHECK/);
    expect(() => recurrence("r2", { book_id: "missing" })).toThrow(
      /FOREIGN KEY/,
    );
    expect(() =>
      db.$client.exec("delete from cost_books where id = 'b2'"),
    ).toThrow(/FOREIGN KEY/);
    expect(
      JSON.stringify(
        rows(
          db,
          "explain query plan select id from cost_recurrences where active = 1 and next_date is not null and next_date <= '2026-02-01'",
        ),
      ),
    ).toContain("cost_recurrences_due_idx");

    // An entry carries the recurrence and the occurrence that booked it: once each, and the entry survives its recurrence.
    const booked = (
      id: string,
      recurrenceId: string | null,
      date: string | null,
    ) =>
      db.$client
        .query(
          "insert into cost_entries (id, book_id, date, title, amount_minor, currency, category, source, recurrence_id, recurrence_date) values (?, 'b2', '2026-02-01', 'Miete', 150000, 'CHF', 'other', 'recurring', ?, ?)",
        )
        .run(id, recurrenceId as never, date as never);
    booked("k2", "r1", "2026-02-01");
    booked("k3", "r1", "2026-03-01");
    expect(() => booked("k4", "r1", "2026-02-01")).toThrow(/UNIQUE/);
    expect(() => booked("k4", "missing", "2026-04-01")).toThrow(/FOREIGN KEY/);
    booked("k4", null, "2026-02-01");
    booked("k5", null, "2026-02-01");
    expect(
      JSON.stringify(
        rows(
          db,
          "explain query plan select id from cost_entries where recurrence_id = 'r1' and recurrence_date = '2026-02-01'",
        ),
      ),
    ).toContain("cost_entries_recurrence_idx");
    db.$client.exec("delete from assets where id = 'a1'");
    expect(rows(db, "select asset_id from cost_recurrences")).toEqual([
      { asset_id: null },
    ]);
    db.$client.exec("delete from cost_recurrences where id = 'r1'");
    expect(
      rows(
        db,
        "select id, recurrence_id, recurrence_date from cost_entries where id in ('k2', 'k3') order by id",
      ),
    ).toEqual([
      { id: "k2", recurrence_id: null, recurrence_date: "2026-02-01" },
      { id: "k3", recurrence_id: null, recurrence_date: "2026-03-01" },
    ]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("add the settlements: positive amounts between two people, a book or none, tied to the people and books", () => {
    const db = databaseAt("0025_calendar_target_remote_name");
    migrateDatabase(db);
    db.$client.exec(
      "insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x')",
    );
    const book = rows(
      db,
      "select id from cost_books where slug = 'haushalt'",
    )[0].id;
    const insert = (
      id: string,
      bookId: string | null,
      from: string,
      to: string,
      amount: number,
    ) =>
      db.$client
        .query(
          "insert into settlements (id, book_id, from_user_id, to_user_id, amount_minor, currency, date) values (?, ?, ?, ?, ?, 'CHF', '2026-04-01')",
        )
        .run(id, bookId as never, from, to, amount);
    insert("s1", null, "u2", "u1", 5000);
    insert("s2", book as string, "u2", "u1", 1);
    expect(() => insert("s3", null, "u2", "u1", 0)).toThrow(/CHECK/);
    expect(() => insert("s3", null, "u2", "u1", -5)).toThrow(/CHECK/);
    expect(() => insert("s3", null, "u1", "u1", 5)).toThrow(/CHECK/);
    expect(() => insert("s3", "missing", "u2", "u1", 5)).toThrow(/FOREIGN KEY/);
    expect(() => insert("s3", null, "u2", "missing", 5)).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.$client.exec("delete from cost_books where slug = 'haushalt'"),
    ).toThrow(/FOREIGN KEY/);
    expect(() => db.$client.exec("delete from users where id = 'u2'")).toThrow(
      /FOREIGN KEY/,
    );
    db.$client.exec("delete from settlements where id = 's2'");
    db.$client.exec("delete from cost_books where slug = 'haushalt'");
    expect(rows(db, "select id, book_id from settlements")).toEqual([
      { id: "s1", book_id: null },
    ]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("make the book that is the default today the default book, wherever it sits in the order", () => {
    const db = databaseAt("0026_cost_books_settlements");
    // The first book that is not archived, by sort order, then creation, is where entries went without a book.
    db.$client.exec(`
      update cost_books set sort_order = 5 where slug = 'wohnung';
      update cost_books set sort_order = 0, archived_at = 1700000000000 where slug = 'haushalt';
      update cost_books set sort_order = 1 where slug = 'auto';
    `);
    migrateDatabase(db);
    expect(
      rows(db, "select slug from cost_books where is_default = 1"),
    ).toEqual([{ slug: "auto" }]);
    expect(
      rows(db, "select count(*) as n from cost_books where is_default = 0")[0]
        .n,
    ).toBe(2);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("flag exactly one cost book as the default, and keep payments, entries and vehicles with their books", () => {
    const db = databaseAt("0026_cost_books_settlements");
    db.$client.exec(`
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x');
      insert into assets (id, kind, name, slug, qr_slug) values ('v1', 'vehicle', 'Auto', 'auto-1', 'dddddddddd');
      insert into vehicle_details (asset_id, plate) values ('v1', 'ZH 000000');
      insert into settlements (id, book_id, from_user_id, to_user_id, amount_minor, currency, date, created_by)
        values ('s1', null, 'u2', 'u1', 500, 'CHF', '2026-04-01', 'u1');
    `);
    migrateDatabase(db);
    expect(
      rows(db, "select slug from cost_books where is_default = 1"),
    ).toEqual([{ slug: "wohnung" }]);
    expect(
      rows(
        db,
        "select cost_book_id from vehicle_details where asset_id = 'v1'",
      ),
    ).toEqual([{ cost_book_id: null }]);
    expect(rows(db, "select id, idempotency_key from settlements")).toEqual([
      { id: "s1", idempotency_key: null },
    ]);

    // A second default is refused by the database; clearing the flag first is fine.
    expect(() =>
      db.$client.exec(
        "update cost_books set is_default = 1 where slug = 'auto'",
      ),
    ).toThrow(/UNIQUE/);
    db.$client.exec(
      "update cost_books set is_default = 0 where slug = 'wohnung'; update cost_books set is_default = 1 where slug = 'auto'",
    );

    // A vehicle remembers a book; deleting the book lets it go.
    const ferien = "b-ferien";
    db.$client.exec(
      `insert into cost_books (id, name, slug) values ('${ferien}', 'Ferien', 'ferien')`,
    );
    db.$client.exec(
      `update vehicle_details set cost_book_id = '${ferien}' where asset_id = 'v1'`,
    );
    expect(() =>
      db.$client.exec(
        "update vehicle_details set cost_book_id = 'missing' where asset_id = 'v1'",
      ),
    ).toThrow(/FOREIGN KEY/);
    db.$client.exec(`delete from cost_books where id = '${ferien}'`);
    expect(
      rows(
        db,
        "select cost_book_id from vehicle_details where asset_id = 'v1'",
      ),
    ).toEqual([{ cost_book_id: null }]);

    // The key of a payment is unique per person who recorded it; payments without a key are never in conflict.
    const pay = (id: string, creator: string | null, key: string | null) =>
      db.$client
        .query(
          "insert into settlements (id, from_user_id, to_user_id, amount_minor, currency, date, created_by, idempotency_key) values (?, 'u2', 'u1', 100, 'CHF', '2026-04-02', ?, ?)",
        )
        .run(id, creator as never, key as never);
    pay("s2", "u1", "key-aaaaaaaa");
    pay("s3", "u2", "key-aaaaaaaa");
    pay("s4", "u1", null);
    pay("s5", "u1", null);
    pay("s6", null, "key-aaaaaaaa");
    pay("s7", null, "key-aaaaaaaa");
    expect(() => pay("s8", "u1", "key-aaaaaaaa")).toThrow(/UNIQUE/);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("link an asset to the vehicle it belongs to without rebuilding the assets table: rows, search triggers and indexes stay, deleting the vehicle unlinks", () => {
    const db = databaseAt("0031_cost_share_amounts");
    db.$client.exec(`
      insert into assets (id, kind, name, slug, qr_slug, room_id) values ('a1', 'device', 'Dachbox', 'dachbox', 'eeeeeeeeee', null);
      insert into assets (id, kind, name, slug, qr_slug) values ('v1', 'vehicle', 'Auto', 'auto', 'ffffffffff');
      insert into vehicle_details (asset_id, plate) values ('v1', 'ZH 000000');
      insert into comments (id, entity_type, entity_id, body_md) values ('c1', 'asset', 'a1', 'Notiz');
    `);
    const triggersOfAssets = (of: DB = db) =>
      rows(
        of,
        "select name, sql from sqlite_master where type = 'trigger' and tbl_name = 'assets' order by name",
      );
    const before = triggersOfAssets();
    expect(before.map((t) => t.name)).toEqual([
      "comments_cleanup_asset",
      "document_links_cleanup_asset",
      "search_assets_ad",
      "search_assets_ai",
      "search_assets_au",
    ]);
    const find = (q: string) =>
      rows(
        db,
        "select ref from search_fts where search_fts match ? and kind = 'asset' order by ref",
        q,
      ).map((r) => r.ref);

    migrateDatabase(db);

    // Nothing was rebuilt: the same triggers (the cleanup of comments and document links, the search index of 0006 and 0016) are there, word for word, right after the migration (0041 replaces the ones of the search), and the rows are as they were.
    expect(triggersOfAssets(databaseAt("0032_asset_parent"))).toEqual(before);
    expect(triggersOfAssets().map((t) => t.name)).toEqual(
      before.map((t) => t.name),
    );
    expect(
      rows(db, "select name from sqlite_master where name like '__new_%'"),
    ).toEqual([]);
    expect(
      rows(db, "select id, name, parent_asset_id from assets order by id"),
    ).toEqual([
      { id: "a1", name: "Dachbox", parent_asset_id: null },
      { id: "v1", name: "Auto", parent_asset_id: null },
    ]);
    expect(rows(db, "select id from comments where entity_id = 'a1'")).toEqual([
      { id: "c1" },
    ]);
    expect(
      rows(
        db,
        "select name from sqlite_master where type = 'index' and tbl_name = 'assets' order by name",
      ).map((r) => r.name),
    ).toEqual(
      expect.arrayContaining([
        "assets_external_idx",
        "assets_kind_idx",
        "assets_parent_asset_id_idx",
        "assets_room_id_idx",
      ]),
    );
    expect(find('"dachbox"*')).toEqual(["a1"]);
    expect(find('"zh000000"*')).toEqual(["v1"]);

    // The search triggers still work after the column was added, and linking an asset leaves the index alone.
    db.$client.exec("update assets set parent_asset_id = 'v1' where id = 'a1'");
    expect(find('"dachbox"*')).toEqual(["a1"]);
    db.$client.exec("update assets set name = 'Skibox' where id = 'a1'");
    expect(find('"dachbox"*')).toEqual([]);
    expect(find('"skibox"*')).toEqual(["a1"]);
    db.$client.exec(
      "insert into assets (id, kind, name, slug, qr_slug, parent_asset_id) values ('a2', 'device', 'Kindersitz', 'kindersitz', 'gggggggggg', 'v1')",
    );
    expect(find('"kindersitz"*')).toEqual(["a2"]);

    // The link is a foreign key to an asset; deleting the vehicle lets its accessories go instead of failing or taking them along.
    expect(() =>
      db.$client.exec(
        "update assets set parent_asset_id = 'missing' where id = 'a1'",
      ),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.$client.exec(
        "insert into assets (id, kind, name, slug, qr_slug, parent_asset_id) values ('a3', 'device', 'x', 'x', 'hhhhhhhhhh', 'missing')",
      ),
    ).toThrow(/FOREIGN KEY/);
    expect(
      rows(
        db,
        "select id from assets where parent_asset_id = 'v1' order by id",
      ),
    ).toEqual([{ id: "a1" }, { id: "a2" }]);
    db.$client.exec("delete from assets where id = 'v1'");
    expect(
      rows(db, "select id, parent_asset_id from assets order by id"),
    ).toEqual([
      { id: "a1", parent_asset_id: null },
      { id: "a2", parent_asset_id: null },
    ]);
    expect(find('"zh000000"*')).toEqual([]);
    expect(find('"skibox"*')).toEqual(["a1"]);
    db.$client.exec("delete from assets where id = 'a1'");
    expect(rows(db, "select id from comments")).toEqual([]);
    expect(find('"skibox"*')).toEqual([]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("add the 3D model of a vehicle: one per vehicle, empty lists by default, gone with the vehicle, and nothing else is rebuilt", () => {
    const db = databaseAt("0032_asset_parent");
    db.$client.exec(`
      insert into assets (id, kind, name, slug, qr_slug) values ('v1', 'vehicle', 'Auto', 'auto', 'iiiiiiiiii');
      insert into assets (id, kind, name, slug, qr_slug) values ('v2', 'vehicle', 'Zweitwagen', 'zweitwagen', 'jjjjjjjjjj');
      insert into vehicle_details (asset_id, plate) values ('v1', 'ZH 000000');
    `);
    const triggersOfAssets = (of: DB = db) =>
      rows(
        of,
        "select name, sql from sqlite_master where type = 'trigger' and tbl_name = 'assets' order by name",
      );
    const before = triggersOfAssets();
    expect(
      rows(db, "select name from sqlite_master where name = 'vehicle_models'"),
    ).toEqual([]);

    migrateDatabase(db);

    expect(triggersOfAssets(databaseAt("0033_vehicle_models"))).toEqual(before);
    expect(triggersOfAssets().map((t) => t.name)).toEqual(
      before.map((t) => t.name),
    );
    expect(
      rows(db, "select name from sqlite_master where name like '__new_%'"),
    ).toEqual([]);
    expect(rows(db, "select id, name from assets order by id")).toEqual([
      { id: "v1", name: "Auto" },
      { id: "v2", name: "Zweitwagen" },
    ]);
    expect(rows(db, "select asset_id, plate from vehicle_details")).toEqual([
      { asset_id: "v1", plate: "ZH 000000" },
    ]);
    expect(
      rows(
        db,
        "select name, type, \"notnull\", pk from pragma_table_info('vehicle_models') order by cid",
      ),
    ).toEqual([
      { name: "asset_id", type: "TEXT", notnull: 1, pk: 1 },
      { name: "sha256", type: "TEXT", notnull: 1, pk: 0 },
      { name: "path", type: "TEXT", notnull: 1, pk: 0 },
      { name: "size", type: "INTEGER", notnull: 1, pk: 0 },
      { name: "filename", type: "TEXT", notnull: 1, pk: 0 },
      { name: "nodes", type: "TEXT", notnull: 1, pk: 0 },
      { name: "part_map", type: "TEXT", notnull: 1, pk: 0 },
      { name: "created_at", type: "INTEGER", notnull: 1, pk: 0 },
      { name: "updated_at", type: "INTEGER", notnull: 1, pk: 0 },
    ]);
    expect(
      rows(
        db,
        "select name from sqlite_master where type = 'index' and tbl_name = 'vehicle_models' and name not like 'sqlite_%'",
      ),
    ).toEqual([{ name: "vehicle_models_sha256_idx" }]);

    // The node list and the part map start empty, the times are the database's.
    const sha = "a".repeat(64);
    db.$client.exec(
      `insert into vehicle_models (asset_id, sha256, path, size, filename) values ('v1', '${sha}', 'aa/${sha}', 1234, 'Auto.glb')`,
    );
    expect(
      rows(
        db,
        "select nodes, part_map, created_at > 0 as dated, updated_at > 0 as touched from vehicle_models",
      ),
    ).toEqual([{ nodes: "[]", part_map: "{}", dated: 1, touched: 1 }]);

    // One model per vehicle; it needs a vehicle row that exists; the same file can serve two vehicles.
    expect(() =>
      db.$client.exec(
        `insert into vehicle_models (asset_id, sha256, path, size, filename) values ('v1', '${sha}', 'aa/${sha}', 1, 'x.glb')`,
      ),
    ).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() =>
      db.$client.exec(
        `insert into vehicle_models (asset_id, sha256, path, size, filename) values ('missing', '${sha}', 'aa/${sha}', 1, 'x.glb')`,
      ),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db.$client.exec(
        "insert into vehicle_models (asset_id, sha256, path, size) values ('v2', 'b', 'b', 1)",
      ),
    ).toThrow(/NOT NULL/);
    db.$client.exec(
      `insert into vehicle_models (asset_id, sha256, path, size, filename) values ('v2', '${sha}', 'aa/${sha}', 1234, 'Auto.glb')`,
    );
    expect(
      rows(
        db,
        "select asset_id from vehicle_models where sha256 = ? order by asset_id",
        sha,
      ),
    ).toEqual([{ asset_id: "v1" }, { asset_id: "v2" }]);

    // Deleting a vehicle takes its model, and only its model.
    db.$client.exec("delete from assets where id = 'v1'");
    expect(rows(db, "select asset_id from vehicle_models")).toEqual([
      { asset_id: "v2" },
    ]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("keep book names and slugs unique, whatever the case", () => {
    const db = databaseAt("0025_calendar_target_remote_name");
    migrateDatabase(db);
    expect(() =>
      db.$client.exec(
        "insert into cost_books (id, name, slug) values ('b1', 'WOHNUNG', 'other')",
      ),
    ).toThrow(/UNIQUE/);
    expect(() =>
      db.$client.exec(
        "insert into cost_books (id, name, slug) values ('b1', 'Ferien', 'wohnung')",
      ),
    ).toThrow(/UNIQUE/);
    db.$client.exec(
      "insert into cost_books (id, name, slug) values ('b1', 'Ferien', 'ferien')",
    );
    expect(
      rows(
        db,
        "select default_split_mode, tax_relevant, sort_order, archived_at from cost_books where id = 'b1'",
      ),
    ).toEqual([
      {
        default_split_mode: "ownership",
        tax_relevant: 0,
        sort_order: 0,
        archived_at: null,
      },
    ]);
  });

  /**
   * What drizzle-kit writes to change a column of a table: a copy, a drop, a rename. Its PRAGMA lines do nothing inside
   * the migrator's transaction, so the migrator itself has to keep foreign keys off while a migration runs.
   */
  const REBUILD_PARENT = `PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE \`__new_parent\` (\`id\` text PRIMARY KEY NOT NULL, \`name\` text NOT NULL, \`extra\` text DEFAULT 'x' NOT NULL);--> statement-breakpoint
INSERT INTO \`__new_parent\`(\`id\`, \`name\`) SELECT \`id\`, \`name\` FROM \`parent\`;--> statement-breakpoint
DROP TABLE \`parent\`;--> statement-breakpoint
ALTER TABLE \`__new_parent\` RENAME TO \`parent\`;--> statement-breakpoint
PRAGMA foreign_keys=ON;`;

  const PARENT_AND_CHILDREN = `CREATE TABLE \`parent\` (\`id\` text PRIMARY KEY NOT NULL, \`name\` text NOT NULL);--> statement-breakpoint
CREATE TABLE \`owned\` (\`id\` text PRIMARY KEY NOT NULL, \`parent_id\` text NOT NULL, FOREIGN KEY (\`parent_id\`) REFERENCES \`parent\`(\`id\`) ON UPDATE no action ON DELETE cascade);--> statement-breakpoint
CREATE TABLE \`linked\` (\`id\` text PRIMARY KEY NOT NULL, \`parent_id\` text, FOREIGN KEY (\`parent_id\`) REFERENCES \`parent\`(\`id\`) ON UPDATE no action ON DELETE set null);`;

  const foreignKeys = (db: DB) =>
    rows(db, "pragma foreign_keys")[0].foreign_keys;

  it("keep the rows that reference a table a migration rebuilds, and switch foreign keys on again", () => {
    const db = emptyDatabase();
    const files: Record<string, string> = { "0000_start": PARENT_AND_CHILDREN };
    migrateDatabase(db, folderOf(files));
    db.$client.exec(`
      insert into parent (id, name) values ('p1', 'eins'), ('p2', 'zwei');
      insert into owned (id, parent_id) values ('o1', 'p1'), ('o2', 'p1'), ('o3', 'p2');
      insert into linked (id, parent_id) values ('l1', 'p1'), ('l2', null);
    `);

    files["0001_rebuild"] = REBUILD_PARENT;
    migrateDatabase(db, folderOf(files));

    expect(rows(db, "select id, name, extra from parent order by id")).toEqual([
      { id: "p1", name: "eins", extra: "x" },
      { id: "p2", name: "zwei", extra: "x" },
    ]);
    expect(rows(db, "select id, parent_id from owned order by id")).toEqual([
      { id: "o1", parent_id: "p1" },
      { id: "o2", parent_id: "p1" },
      { id: "o3", parent_id: "p2" },
    ]);
    expect(rows(db, "select id, parent_id from linked order by id")).toEqual([
      { id: "l1", parent_id: "p1" },
      { id: "l2", parent_id: null },
    ]);
    expect(foreignKeys(db)).toBe(1);

    // The rebuilt table is the parent again: the foreign keys act as before.
    db.$client.exec("delete from parent where id = 'p2'");
    expect(rows(db, "select id from owned order by id")).toEqual([
      { id: "o1" },
      { id: "o2" },
    ]);
    expect(() =>
      db.$client.exec(
        "insert into owned (id, parent_id) values ('o9', 'nobody')",
      ),
    ).toThrow(/FOREIGN KEY/);
  });

  it("refuse a migration that leaves a row pointing at nothing, and leave the database as it was", () => {
    const db = emptyDatabase();
    const files: Record<string, string> = { "0000_start": PARENT_AND_CHILDREN };
    migrateDatabase(db, folderOf(files));
    db.$client.exec(`
      insert into parent (id, name) values ('p1', 'eins');
      insert into owned (id, parent_id) values ('o1', 'p1');
    `);

    // With foreign keys off, deleting a parent removes nothing from its children: a migration has to do that itself.
    files["0001_forgot_the_children"] =
      "ALTER TABLE `parent` ADD `later` text;--> statement-breakpoint\nDELETE FROM `parent`;";
    const folder = folderOf(files);
    expect(() => migrateDatabase(db, folder)).toThrow(/owned.*parent/s);

    // Nothing of it stays: not the column, not the row, not the entry in the list of applied migrations.
    expect(rows(db, "select name from pragma_table_info('parent')")).toEqual([
      { name: "id" },
      { name: "name" },
    ]);
    expect(rows(db, "select id from parent")).toEqual([{ id: "p1" }]);
    expect(
      rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(1);
    expect(foreignKeys(db)).toBe(1);
    // It is refused again at the next start, not forgotten.
    expect(() => migrateDatabase(db, folder)).toThrow();
  });

  /** Puts in a row the database itself would refuse, the way a restore or an old bug can have left one. */
  function plantOrphan(db: DB, statement: string) {
    db.$client.exec("PRAGMA foreign_keys = OFF");
    try {
      db.$client.exec(statement);
    } finally {
      db.$client.exec("PRAGMA foreign_keys = ON");
    }
  }

  it("upgrade a database that already had a row pointing at nothing, leave the row alone and name it by table and count only", () => {
    const db = emptyDatabase();
    const files: Record<string, string> = { "0000_start": PARENT_AND_CHILDREN };
    migrateDatabase(db, folderOf(files));
    plantOrphan(
      db,
      "insert into owned (id, parent_id) values ('orphan-row', 'missing-parent')",
    );
    files["0001_later"] = "ALTER TABLE `parent` ADD `later` text;";

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      migrateDatabase(db, folderOf(files));
      const logged = JSON.stringify(warn.mock.calls);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(logged).toContain("owned");
      expect(logged).toContain("parent");
      expect(logged).not.toContain("orphan-row");
      expect(logged).not.toContain("missing-parent");
    } finally {
      warn.mockRestore();
    }

    expect(rows(db, "select name from pragma_table_info('parent')")).toEqual([
      { name: "id" },
      { name: "name" },
      { name: "later" },
    ]);
    expect(rows(db, "select id from owned")).toEqual([{ id: "orphan-row" }]);
    expect(
      rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(2);
    expect(foreignKeys(db)).toBe(1);
  });

  it("bring a database of the last release up to date although a row of it already pointed at nothing", () => {
    const db = databaseAt("0014_cost_document_link_cleanup");
    plantOrphan(
      db,
      "insert into service_log (id, asset_id, date, kind, title) values ('s1', 'no-such-asset', '2026-01-02', 'maintenance', 'Entkalkt')",
    );
    expect(rows(db, "pragma foreign_key_check")).toHaveLength(1);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      migrateDatabase(db);
    } finally {
      warn.mockRestore();
    }

    expect(
      rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(journal().entries.length);
    expect(rows(db, "select title from service_log")).toEqual([
      { title: "Entkalkt" },
    ]);
    expect(
      rows(db, "select name from sqlite_master where name = 'cost_books'"),
    ).toHaveLength(1);
    expect(rows(db, "pragma foreign_key_check")).toHaveLength(1);
    expect(foreignKeys(db)).toBe(1);
  });

  it("still refuse a migration that adds to the rows pointing at nothing when the database already had some, and accept one that removes them", () => {
    const db = emptyDatabase();
    const files: Record<string, string> = { "0000_start": PARENT_AND_CHILDREN };
    migrateDatabase(db, folderOf(files));
    plantOrphan(
      db,
      "insert into owned (id, parent_id) values ('o1', 'missing-one')",
    );
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      // One more in the same pair of tables: the count grew.
      files["0001_one_more"] =
        "INSERT INTO `owned` (`id`, `parent_id`) VALUES ('o2', 'missing-two');";
      const more = folderOf(files);
      expect(() => migrateDatabase(db, more)).toThrow(/owned -> parent/);
      expect(rows(db, "select id from owned")).toEqual([{ id: "o1" }]);
      expect(
        rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
      ).toBe(1);

      // The same count in another pair is new as well.
      files["0001_one_more"] =
        "INSERT INTO `linked` (`id`, `parent_id`) VALUES ('l1', 'missing-three');";
      const other = folderOf(files);
      expect(() => migrateDatabase(db, other)).toThrow(/linked -> parent/);
      expect(rows(db, "select id from linked")).toEqual([]);

      // A migration that cleans up after an old bug is welcome.
      files["0001_one_more"] =
        "DELETE FROM `owned` WHERE `parent_id` NOT IN (SELECT `id` FROM `parent`);";
      migrateDatabase(db, folderOf(files));
      expect(rows(db, "select id from owned")).toEqual([]);
      expect(rows(db, "pragma foreign_key_check")).toEqual([]);
    } finally {
      quiet.mockRestore();
    }
  });

  it("word the refusal by the pairs of tables and how many rows are new, with no row in it", () => {
    const db = emptyDatabase();
    const files: Record<string, string> = { "0000_start": PARENT_AND_CHILDREN };
    migrateDatabase(db, folderOf(files));
    plantOrphan(
      db,
      "insert into owned (id, parent_id) values ('o1', 'missing-one')",
    );
    files["0001_more"] =
      "INSERT INTO `owned` (`id`, `parent_id`) VALUES ('o2', 'missing-two'), ('o3', 'missing-three');";
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      let message = "";
      try {
        migrateDatabase(db, folderOf(files));
      } catch (err) {
        message = (err as Error).message;
        expect((err as Error).name).toBe("MigrationIntegrityError");
      }
      expect(message).toContain("owned -> parent (2 new)");
      expect(message).not.toMatch(/missing-|o[123]\b/);
      expect(message).toMatch(/rolled back/);
    } finally {
      quiet.mockRestore();
    }
  });

  it("apply the pending migrations of a group together or not at all", () => {
    const db = emptyDatabase();
    const files: Record<string, string> = { "0000_start": PARENT_AND_CHILDREN };
    migrateDatabase(db, folderOf(files));

    files["0001_fine"] = "ALTER TABLE `parent` ADD `a` text;";
    files["0002_dangling"] =
      "INSERT INTO `owned` (`id`, `parent_id`) VALUES ('o1', 'nobody');";
    expect(() => migrateDatabase(db, folderOf(files))).toThrow();

    expect(rows(db, "select name from pragma_table_info('parent')")).toEqual([
      { name: "id" },
      { name: "name" },
    ]);
    expect(
      rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(1);

    // Without the dangling row both go in.
    files["0002_dangling"] = "ALTER TABLE `parent` ADD `b` text;";
    migrateDatabase(db, folderOf(files));
    expect(
      rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(3);
    expect(foreignKeys(db)).toBe(1);
  });

  it("commit the groups that came before the one that fails, and none of the failing group", () => {
    const db = emptyDatabase();
    const files: Record<string, string> = { "0000_start": PARENT_AND_CHILDREN };
    migrateDatabase(db, folderOf(files));

    // A group is a run of migrations that share the foreign key setting: 0001 runs with them off, 0002 on, 0003 off again.
    MIGRATIONS_WITH_FOREIGN_KEYS.add("0002_with_foreign_keys");
    try {
      files["0001_off"] = "ALTER TABLE `parent` ADD `a` text;";
      files["0002_with_foreign_keys"] = "ALTER TABLE `parent` ADD `b` text;";
      files["0003_off_again"] =
        "INSERT INTO `owned` (`id`, `parent_id`) VALUES ('o1', 'nobody');";
      expect(() => migrateDatabase(db, folderOf(files))).toThrow(
        /owned -> parent/,
      );
    } finally {
      MIGRATIONS_WITH_FOREIGN_KEYS.delete("0002_with_foreign_keys");
    }

    expect(rows(db, "select name from pragma_table_info('parent')")).toEqual([
      { name: "id" },
      { name: "name" },
      { name: "a" },
      { name: "b" },
    ]);
    expect(rows(db, "select id from owned")).toEqual([]);
    expect(
      rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(3);
    expect(foreignKeys(db)).toBe(1);
  });

  it("switch foreign keys on again when a migration fails for another reason", () => {
    const db = emptyDatabase();
    const files = {
      "0000_broken":
        "CREATE TABLE `a` (`id` text);--> statement-breakpoint\nSELECT * FROM `missing`;",
    };
    expect(() => migrateDatabase(db, folderOf(files))).toThrow(/missing/);
    expect(foreignKeys(db)).toBe(1);
    expect(rows(db, "select name from sqlite_master where name = 'a'")).toEqual(
      [],
    );
  });

  it("refuse to run inside a transaction, where the foreign keys pragma would silently do nothing", () => {
    const db = emptyDatabase();
    db.$client.exec("BEGIN");
    expect(() =>
      migrateDatabase(db, folderOf({ "0000_start": PARENT_AND_CHILDREN })),
    ).toThrow(/transaction/);
    db.$client.exec("ROLLBACK");
  });

  it("run a migration that only changes data once, although a second instance had looked at the list before the first got in", () => {
    const dir = mkdtempSync(join(tmpdir(), "hauswart-migrations-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "shared.db");
    const first = openDatabase(path);
    const second = openDatabase(path);
    cleanup.push(() => first.$client.close());
    cleanup.push(() => second.$client.close());

    const files: Record<string, string> = {
      "0000_start":
        "CREATE TABLE `runs` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `note` text);",
    };
    migrateDatabase(first, folderOf(files));
    files["0001_data_only"] = "INSERT INTO `runs` (`note`) VALUES ('once');";
    const folder = folderOf(files);

    // The second instance has seen 0001 pending; before it gets the database to itself the first one applies it.
    let interleaved = 0;
    const exec = second.$client.exec.bind(second.$client);
    second.$client.exec = (statement: string) => {
      if (/foreign_keys\s*=\s*OFF/i.test(statement) && interleaved++ === 0) {
        migrateDatabase(first, folder);
      }
      return exec(statement);
    };
    migrateDatabase(second, folder);

    expect(interleaved).toBeGreaterThan(0);
    expect(rows(first, "select note from runs")).toEqual([{ note: "once" }]);
    expect(
      rows(first, "select count(*) as n from __drizzle_migrations")[0].n,
    ).toBe(2);
    expect(foreignKeys(second)).toBe(1);
  });

  describe("safety copy before migrating", () => {
    const COPY = /^old\.db\.pre-migrate-\d{8}-\d{6}(-\d+)?\.db$/;
    const fileOf = (db: DB) =>
      (
        rows(db, "pragma database_list").find((r) => r.name === "main") as {
          file: string;
        }
      ).file;
    const copiesNextTo = (db: DB, base = "old.db") =>
      readdirSync(dirname(fileOf(db)))
        .filter((f) => f.startsWith(`${base}.pre-migrate-`))
        .sort();
    const quiet = () =>
      vi.spyOn(console, "info").mockImplementation(() => undefined);

    afterEach(() => {
      delete process.env.HAUSWART_MIGRATION_BACKUP;
    });

    it("is written next to a database that has data, before the first pending migration touches it", () => {
      const db = databaseAt("0014_cost_document_link_cleanup");
      db.$client.exec(
        "insert into assets (id, kind, name, slug, qr_slug) values ('a1', 'device', 'Backofen', 'backofen', 'aaaaaaaaaa')",
      );
      const info = quiet();
      try {
        migrateDatabase(db);
        const logged = info.mock.calls.map((c) => String(c[0]));
        const written = logged.filter((l) => l.includes("migrations.safety"));
        expect(written).toHaveLength(1);
        expect(JSON.parse(written[0]!)).toEqual({
          event: "migrations.safety_copy",
          file: copiesNextTo(db)[0],
        });
        expect(written[0]).not.toContain(dirname(fileOf(db)));
      } finally {
        info.mockRestore();
      }

      const copies = copiesNextTo(db);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatch(COPY);
      expect(
        readdirSync(dirname(fileOf(db))).filter((f) => f.endsWith(".partial")),
      ).toEqual([]);

      // The copy is the database as it was: its data, none of the new tables, the migrations of the release it came from.
      const copy = new Database(join(dirname(fileOf(db)), copies[0]!), {
        readonly: true,
      });
      try {
        expect(copy.query("select name from assets").all()).toEqual([
          { name: "Backofen" },
        ]);
        expect(
          copy
            .query("select name from sqlite_master where name = 'cost_books'")
            .all(),
        ).toEqual([]);
        expect(
          copy.query("select count(*) as n from __drizzle_migrations").get(),
        ).toEqual({ n: 15 });
        expect(copy.query("pragma integrity_check").get()).toEqual({
          integrity_check: "ok",
        });
      } finally {
        copy.close();
      }
      // The database itself went on to the end.
      expect(
        rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
      ).toBe(journal().entries.length);
    });

    it("is not written for a database without data, for one that is up to date, or for one in memory", () => {
      const fresh = emptyDatabase();
      migrateDatabase(fresh, folderOf({ "0000_start": PARENT_AND_CHILDREN }));
      expect(
        readdirSync(dirname(fileOf(fresh))).filter((f) =>
          f.includes("pre-migrate"),
        ),
      ).toEqual([]);

      const current = databaseAt("0014_cost_document_link_cleanup");
      migrateDatabase(current);
      expect(copiesNextTo(current)).toHaveLength(1);
      migrateDatabase(current);
      expect(copiesNextTo(current)).toHaveLength(1);

      const memory = openDatabase(":memory:");
      cleanup.push(() => memory.$client.close());
      const files = { "0000_start": PARENT_AND_CHILDREN };
      migrateDatabase(memory, folderOf(files));
      expect(() =>
        migrateDatabase(
          memory,
          folderOf({
            ...files,
            "0001_next": "ALTER TABLE `parent` ADD `a` text;",
          }),
        ),
      ).not.toThrow();
      expect(
        rows(memory, "select name from pragma_table_info('parent')"),
      ).toHaveLength(3);
    });

    it("can be turned off with HAUSWART_MIGRATION_BACKUP or by the caller, and a typo is not taken for off", () => {
      process.env.HAUSWART_MIGRATION_BACKUP = "false";
      const off = databaseAt("0014_cost_document_link_cleanup");
      migrateDatabase(off);
      expect(copiesNextTo(off)).toEqual([]);

      delete process.env.HAUSWART_MIGRATION_BACKUP;
      const option = databaseAt("0014_cost_document_link_cleanup");
      migrateDatabase(option, join(process.cwd(), "drizzle"), {
        safetyCopy: false,
      });
      expect(copiesNextTo(option)).toEqual([]);

      process.env.HAUSWART_MIGRATION_BACKUP = "true";
      const on = databaseAt("0014_cost_document_link_cleanup");
      const info = quiet();
      try {
        migrateDatabase(on);
      } finally {
        info.mockRestore();
      }
      expect(copiesNextTo(on)).toHaveLength(1);

      process.env.HAUSWART_MIGRATION_BACKUP = "flase";
      const typo = databaseAt("0014_cost_document_link_cleanup");
      expect(() => migrateDatabase(typo)).toThrow(/HAUSWART_MIGRATION_BACKUP/);
      expect(
        rows(typo, "select count(*) as n from __drizzle_migrations")[0].n,
      ).toBe(15);
    });

    it("keeps the newest three, tells copies of the same second apart, and leaves other files alone", () => {
      const db = emptyDatabase();
      const dir = dirname(fileOf(db));
      writeFileSync(join(dir, "empty.db.pre-migrate-notes.txt"), "mine");
      writeFileSync(join(dir, "other.db.pre-migrate-20200101-000000.db"), "x");
      const files: Record<string, string> = {
        "0000_start": PARENT_AND_CHILDREN,
      };
      migrateDatabase(db, folderOf(files));
      db.$client.exec("insert into parent (id, name) values ('p1', 'eins')");
      expect(copiesNextTo(db, "empty.db")).toEqual([
        "empty.db.pre-migrate-notes.txt",
      ]);

      const clock = (second: number) => () =>
        new Date(Date.UTC(2026, 9, 12, 6, 30, second));
      const info = quiet();
      try {
        for (const [i, second] of [1, 2, 3, 3, 3, 4].entries()) {
          files[`000${i + 1}_next`] =
            `ALTER TABLE \`parent\` ADD \`c${i}\` text;`;
          migrateDatabase(db, folderOf(files), { now: clock(second) });
        }
      } finally {
        info.mockRestore();
      }

      expect(
        copiesNextTo(db, "empty.db").filter((f) => f.endsWith(".db")),
      ).toEqual([
        "empty.db.pre-migrate-20261012-063003-2.db",
        "empty.db.pre-migrate-20261012-063003-3.db",
        "empty.db.pre-migrate-20261012-063004.db",
      ]);
      expect(readdirSync(dir)).toEqual(
        expect.arrayContaining([
          "empty.db.pre-migrate-notes.txt",
          "other.db.pre-migrate-20200101-000000.db",
        ]),
      );
      // The newest copy is the database as it was before the last migration.
      const newest = new Database(
        join(dir, "empty.db.pre-migrate-20261012-063004.db"),
        { readonly: true },
      );
      try {
        expect(
          newest
            .query("select name from pragma_table_info('parent')")
            .all()
            .map((r) => (r as { name: string }).name),
        ).toEqual(["id", "name", "c0", "c1", "c2", "c3", "c4"]);
        expect(newest.query("select id from parent").all()).toEqual([
          { id: "p1" },
        ]);
      } finally {
        newest.close();
      }
    });

    it("stops before changing anything when the copy cannot be written", () => {
      const db = databaseAt("0014_cost_document_link_cleanup");
      const dir = dirname(fileOf(db));
      // A directory where the copy would be written first.
      mkdirSync(join(dir, "old.db.pre-migrate-20261012-063000.db.partial"));
      expect(() =>
        migrateDatabase(db, join(process.cwd(), "drizzle"), {
          now: () => new Date(Date.UTC(2026, 9, 12, 6, 30, 0)),
        }),
      ).toThrow(/HAUSWART_MIGRATION_BACKUP/);
      expect(
        rows(db, "select count(*) as n from __drizzle_migrations")[0].n,
      ).toBe(15);
      expect(basename(fileOf(db))).toBe("old.db");
      expect(foreignKeys(db)).toBe(1);
    });
  });

  it("add several payers, conversions and people outside the household: shares and payments keep their members, the new columns start empty, and the rebuilt tables keep their rules", () => {
    const db = databaseAt("0034_task_steps");
    db.$client.exec(
      "insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x')",
    );
    const book = rows(
      db,
      "select id from cost_books where slug = 'haushalt'",
    )[0].id as string;
    const run = (sql: string, ...params: unknown[]) =>
      db.$client.query(sql).run(...(params as never[]));
    run(
      `insert into cost_entries (id, book_id, date, title, amount_minor, currency, category, paid_by_user_id, split_mode, counts_as_expense, deductible, source)
         values ('k1', ?1, '2026-01-05', 'Einkauf', 10001, 'CHF', 'groceries', 'u1', 'custom', 1, 'unknown', 'manual'),
                ('k2', ?1, '2026-02-05', 'Hotel', 20000, 'EUR', 'travel', 'u2', 'equal', 1, 'unknown', 'manual')`,
      book,
    );
    db.$client.exec(`
      insert into cost_entry_shares (entry_id, user_id, share_bps, share_minor) values ('k1', 'u1', 6667, 6667), ('k1', 'u2', 3333, 3334), ('k2', 'u1', 5000, null), ('k2', 'u2', 5000, null);
    `);
    run(
      `insert into settlements (id, book_id, from_user_id, to_user_id, amount_minor, currency, date, note, created_by, idempotency_key, created_at, updated_at)
         values ('s1', null, 'u2', 'u1', 5000, 'CHF', '2026-04-01', 'Notiz', 'u2', 'key-0000001', 1767600000000, 1767600001000),
                ('s2', ?, 'u1', 'u2', 1, 'EUR', '2026-04-02', null, null, null, 1767600002000, 1767600003000)`,
      book,
    );
    const entriesBefore = rows(db, "select * from cost_entries order by id");

    migrateDatabase(db);

    // Entries only gain empty columns.
    const entriesAfter = rows(db, "select * from cost_entries order by id");
    expect(entriesAfter.map((r) => r.id)).toEqual(["k1", "k2"]);
    for (const [i, row] of entriesAfter.entries()) {
      expect(row).toMatchObject({
        ...entriesBefore[i],
        exchange_rate: null,
        base_amount_minor: null,
        base_currency: null,
      });
    }
    // Every share kept its member and its amounts.
    expect(
      rows(
        db,
        "select entry_id, user_id, participant_id, share_bps, share_minor from cost_entry_shares order by entry_id, user_id",
      ),
    ).toEqual([
      {
        entry_id: "k1",
        user_id: "u1",
        participant_id: null,
        share_bps: 6667,
        share_minor: 6667,
      },
      {
        entry_id: "k1",
        user_id: "u2",
        participant_id: null,
        share_bps: 3333,
        share_minor: 3334,
      },
      {
        entry_id: "k2",
        user_id: "u1",
        participant_id: null,
        share_bps: 5000,
        share_minor: null,
      },
      {
        entry_id: "k2",
        user_id: "u2",
        participant_id: null,
        share_bps: 5000,
        share_minor: null,
      },
    ]);
    // Every payment kept its people, book, key and times.
    const empty = {
      from_participant_id: null,
      to_participant_id: null,
      exchange_rate: null,
      base_amount_minor: null,
      base_currency: null,
    };
    expect(rows(db, "select * from settlements order by id")).toEqual([
      {
        ...empty,
        id: "s1",
        book_id: null,
        from_user_id: "u2",
        to_user_id: "u1",
        amount_minor: 5000,
        currency: "CHF",
        date: "2026-04-01",
        note: "Notiz",
        created_by: "u2",
        idempotency_key: "key-0000001",
        created_at: 1767600000000,
        updated_at: 1767600001000,
      },
      {
        ...empty,
        id: "s2",
        book_id: book,
        from_user_id: "u1",
        to_user_id: "u2",
        amount_minor: 1,
        currency: "EUR",
        date: "2026-04-02",
        note: null,
        created_by: null,
        idempotency_key: null,
        created_at: 1767600002000,
        updated_at: 1767600003000,
      },
    ]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
    expect(foreignKeys(db)).toBe(1);
    expect(
      rows(db, "select count(*) as n from cost_book_participants"),
    ).toEqual([{ n: 0 }]);
    expect(rows(db, "select count(*) as n from cost_entry_payers")).toEqual([
      { n: 0 },
    ]);

    // The people of a book are a member or a name, not both and not neither; a name is unique in a book whatever the case.
    run(
      "insert into cost_book_participants (id, book_id, name) values ('p1', ?1, 'Carla'), ('p2', ?1, 'Dario')",
      book,
    );
    expect(() =>
      run(
        "insert into cost_book_participants (id, book_id, name, user_id) values ('p3', ?, 'X', 'u1')",
        book,
      ),
    ).toThrow(/CHECK/);
    expect(() =>
      run(
        "insert into cost_book_participants (id, book_id) values ('p3', ?)",
        book,
      ),
    ).toThrow(/CHECK/);
    expect(() =>
      run(
        "insert into cost_book_participants (id, book_id, name) values ('p3', ?, 'carla')",
        book,
      ),
    ).toThrow(/UNIQUE/);
    expect(() =>
      run(
        "insert into cost_book_participants (id, book_id, name) values ('p3', ?, '')",
        book,
      ),
    ).toThrow(/CHECK/);
    run(
      "insert into cost_book_participants (id, book_id, user_id) values ('p3', ?, 'u1')",
      book,
    );
    expect(() =>
      run(
        "insert into cost_book_participants (id, book_id, user_id) values ('p4', ?, 'u1')",
        book,
      ),
    ).toThrow(/UNIQUE/);

    // A share is one person, once per entry: a member or a person outside the household.
    run(
      "insert into cost_entry_shares (entry_id, participant_id, share_bps) values ('k1', 'p1', 100)",
    );
    expect(() =>
      run(
        "insert into cost_entry_shares (entry_id, participant_id, share_bps) values ('k1', 'p1', 100)",
      ),
    ).toThrow(/UNIQUE/);
    expect(() =>
      run(
        "insert into cost_entry_shares (entry_id, user_id, share_bps) values ('k1', 'u1', 100)",
      ),
    ).toThrow(/UNIQUE/);
    expect(() =>
      run(
        "insert into cost_entry_shares (entry_id, user_id, participant_id, share_bps) values ('k2', 'u1', 'p1', 100)",
      ),
    ).toThrow(/CHECK/);
    expect(() =>
      run(
        "insert into cost_entry_shares (entry_id, share_bps) values ('k2', 100)",
      ),
    ).toThrow(/CHECK/);
    expect(() =>
      run(
        "insert into cost_entry_shares (entry_id, participant_id, share_bps) values ('k2', 'nobody', 100)",
      ),
    ).toThrow(/FOREIGN KEY/);

    // A payer is one person with a positive amount, once per entry.
    run(
      "insert into cost_entry_payers (entry_id, user_id, amount_minor) values ('k1', 'u1', 6000), ('k1', 'u2', 4001)",
    );
    run(
      "insert into cost_entry_payers (entry_id, participant_id, amount_minor) values ('k2', 'p2', 20000)",
    );
    expect(() =>
      run(
        "insert into cost_entry_payers (entry_id, user_id, amount_minor) values ('k1', 'u1', 5)",
      ),
    ).toThrow(/UNIQUE/);
    expect(() =>
      run(
        "insert into cost_entry_payers (entry_id, user_id, amount_minor) values ('k2', 'u1', 0)",
      ),
    ).toThrow(/CHECK/);
    expect(() =>
      run(
        "insert into cost_entry_payers (entry_id, amount_minor) values ('k2', 5)",
      ),
    ).toThrow(/CHECK/);

    // A payment: each side is one person, the two differ, an outside person needs a book, the amount is positive and
    // the key of a person is used once.
    type Side = { user?: string; participant?: string };
    const pay = (
      id: string,
      bookId: string | null,
      from: Side,
      to: Side,
      amount = 100,
    ) =>
      run(
        "insert into settlements (id, book_id, from_user_id, from_participant_id, to_user_id, to_participant_id, amount_minor, currency, date) values (?, ?, ?, ?, ?, ?, ?, 'CHF', '2026-05-01')",
        id,
        bookId,
        from.user ?? null,
        from.participant ?? null,
        to.user ?? null,
        to.participant ?? null,
        amount,
      );
    pay("s3", book, { participant: "p1" }, { user: "u1" });
    pay("s4", book, { user: "u1" }, { participant: "p2" });
    expect(() =>
      pay("s5", null, { participant: "p1" }, { user: "u1" }),
    ).toThrow(/CHECK/);
    expect(() =>
      pay("s5", book, { user: "u1", participant: "p1" }, { user: "u2" }),
    ).toThrow(/CHECK/);
    expect(() => pay("s5", book, {}, { user: "u2" })).toThrow(/CHECK/);
    expect(() => pay("s5", book, { user: "u1" }, { user: "u1" })).toThrow(
      /CHECK/,
    );
    expect(() =>
      pay("s5", book, { participant: "p1" }, { participant: "p1" }),
    ).toThrow(/CHECK/);
    expect(() => pay("s5", book, { user: "u1" }, { user: "u2" }, 0)).toThrow(
      /CHECK/,
    );
    expect(() =>
      run(
        "insert into settlements (id, from_user_id, to_user_id, amount_minor, currency, date, created_by, idempotency_key) values ('s5', 'u1', 'u2', 5, 'CHF', '2026-05-01', 'u2', 'key-0000001')",
      ),
    ).toThrow(/UNIQUE/);

    // A person outside the household cannot be deleted while an entry or a payment names them, and an entry's people go with it.
    expect(() =>
      run("delete from cost_book_participants where id = 'p1'"),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      run("delete from cost_book_participants where id = 'p2'"),
    ).toThrow(/FOREIGN KEY/);
    run("delete from cost_entries where id in ('k1', 'k2')");
    expect(rows(db, "select count(*) as n from cost_entry_shares")).toEqual([
      { n: 0 },
    ]);
    expect(rows(db, "select count(*) as n from cost_entry_payers")).toEqual([
      { n: 0 },
    ]);
    run("delete from settlements where id in ('s3', 's4')");
    run("delete from cost_book_participants where id in ('p1', 'p2')");
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("keep the shares and payers of an entry reachable by the entry, on a fresh database and on one that stopped at 0035, so reading them and deleting an entry never scans the table", () => {
    // 0035 swapped the primary key (entry_id, user_id) of cost_entry_shares for two PARTIAL unique indexes (and
    // cost_entry_payers never had one). SQLite cannot use a partial index for `where entry_id = ?`, so the lookup and the
    // foreign key cascade of a deleted entry scanned the whole table (4,000 entries: 74 ms before, 20 s after).
    const plans = (db: DB, table: string) =>
      [
        { sql: `select * from ${table} where entry_id = ?`, params: ["a"] },
        {
          sql: `select * from ${table} where entry_id in (?, ?)`,
          params: ["a", "b"],
        },
        { sql: `delete from ${table} where entry_id = ?`, params: ["a"] },
      ].map(({ sql, params }) => ({
        sql,
        plan: rows(db, `explain query plan ${sql}`, ...params).map(
          (r) => r.detail as string,
        ),
      }));
    const upgraded = databaseAt("0035_cost_groups_currency_payers");
    migrateDatabase(upgraded);
    const fresh = emptyDatabase();
    migrateDatabase(fresh);
    for (const db of [fresh, upgraded]) {
      for (const table of ["cost_entry_shares", "cost_entry_payers"]) {
        for (const { sql, plan } of plans(db, table)) {
          expect(plan.join(" | "), sql).toMatch(/USING (COVERING )?INDEX/);
          expect(plan.join(" | "), sql).not.toMatch(/\bSCAN\b/);
        }
        // The index is a whole one: a partial index cannot answer the question.
        const onEntry = rows(db, `pragma index_list(${table})`).filter(
          (index) =>
            index.partial === 0 &&
            rows(db, `pragma index_info(${index.name as string})`)[0]?.name ===
              "entry_id",
        );
        expect(
          onEntry.map((index) => index.name),
          table,
        ).toEqual([`${table}_entry_id_idx`]);
      }
    }
  });

  it("let a fixed task have several assignees: the single assignee becomes a list of one, the cached verdict follows, and nothing else is rebuilt", () => {
    const db = databaseAt("0037_comment_body_html");
    db.$client.exec(`
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x');
      insert into tasks (id, title, trigger, assign_mode, assignee_user_id, rotation_order) values
        ('t-fixed', 'Fest', '{}', 'fixed', 'u1', '[]'),
        ('t-none', 'Niemand', '{}', 'none', null, '[]'),
        ('t-rotate', 'Abwechselnd', '{}', 'rotate', null, '["u1","u2"]');
      insert into task_state (task_id, status, due_kind, occurrence_key, current_assignee_user_id, evaluated_at) values
        ('t-fixed', 'open', 'exact', '2026-07-01', 'u1', 0),
        ('t-none', 'open', 'exact', '2026-07-01', null, 0),
        ('t-rotate', 'open', 'exact', '2026-07-01', 'u2', 0);
    `);
    const tablesBefore = rows(
      db,
      "select name from sqlite_master where type = 'table' order by name",
    );

    migrateDatabase(db);

    expect(
      rows(
        db,
        "select id, assignee_user_id, assignee_user_ids from tasks order by id",
      ),
    ).toEqual([
      { id: "t-fixed", assignee_user_id: "u1", assignee_user_ids: '["u1"]' },
      { id: "t-none", assignee_user_id: null, assignee_user_ids: "[]" },
      { id: "t-rotate", assignee_user_id: null, assignee_user_ids: "[]" },
    ]);
    expect(
      rows(
        db,
        "select task_id, current_assignee_user_id, current_assignee_user_ids from task_state order by task_id",
      ),
    ).toEqual([
      {
        task_id: "t-fixed",
        current_assignee_user_id: "u1",
        current_assignee_user_ids: '["u1"]',
      },
      {
        task_id: "t-none",
        current_assignee_user_id: null,
        current_assignee_user_ids: "[]",
      },
      {
        task_id: "t-rotate",
        current_assignee_user_id: "u2",
        current_assignee_user_ids: '["u2"]',
      },
    ]);
    // Every table is still there, and the only tables later migrations added are the idempotency keys (0039), the push
    // subscriptions (0042), the words of the search index (0043), the floor plans (0044) and those of two-step sign-in and
    // passkeys (0045): a stray table, or one left over from the rebuild, still fails here.
    const tablesAfter = rows(
      db,
      "select name from sqlite_master where type = 'table' order by name",
    );
    expect(tablesAfter).toEqual(expect.arrayContaining(tablesBefore));
    const before = new Set(tablesBefore.map((t) => t.name));
    expect(tablesAfter.filter((t) => !before.has(t.name))).toEqual([
      { name: "floor_plan_assets" },
      { name: "floor_plan_rooms" },
      { name: "floor_plans" },
      { name: "idempotency_keys" },
      { name: "passkeys" },
      { name: "push_subscriptions" },
      { name: "recovery_codes" },
      { name: "search_vocab" },
      { name: "two_factor" },
    ]);
    expect(
      rows(db, "select name from sqlite_master where name like '__new_%'"),
    ).toEqual([]);

    // A task made after the migration starts with an empty list, and the old columns still let go of a user.
    db.$client.exec(
      "insert into tasks (id, title, trigger) values ('t-new', 'Neu', '{}')",
    );
    expect(
      rows(db, "select assignee_user_ids from tasks where id = 't-new'"),
    ).toEqual([{ assignee_user_ids: "[]" }]);
    expect(rows(db, "pragma foreign_key_check")).toEqual([]);
  });

  it("give receipt tasks the fill's columns and turn the new notification kinds on for saved choices (defects since 0042)", () => {
    const db = databaseAt("0039_idempotency_keys");
    db.$client.exec(`
      insert into users (id, username, password_hash) values ('u1', 'anna', 'x'), ('u2', 'ben', 'x'), ('u3', 'cleo', 'x');
      insert into ai_tasks (id, kind, created_by_user_id) values ('t1', 'receipt', 'u1');
      insert into notification_prefs (user_id, push_enabled, push_stages, updated_at) values
        ('u1', 1, '["due","overdue"]', 1000),
        ('u2', 0, '["comment"]', 1000),
        ('u3', 1, '[]', 1000);
    `);

    migrateDatabase(db);

    expect(
      rows(
        db,
        "select odometer, odometer_unit, full_tank, fuel_date from ai_tasks",
      ),
    ).toEqual([
      {
        odometer: null,
        odometer_unit: null,
        full_tank: null,
        fuel_date: null,
      },
    ]);
    const prefs = rows(
      db,
      "select user_id, push_stages, updated_at from notification_prefs order by user_id",
    );
    expect(prefs.map((p) => [p.user_id, p.push_stages])).toEqual([
      ["u1", '["due","overdue","receipt","budget","defect"]'],
      ["u2", '["comment","receipt","budget","defect"]'],
      ["u3", "[]"],
    ]);
    // Changed rows are dated, so a cached copy of the settings is fetched again.
    expect(Number(prefs[0].updated_at)).toBeGreaterThan(1000);
    expect(prefs[2].updated_at).toBe(1000);
  });

  it("give assets a barcode and rebuild their search rows, so a serial number is found without its separators", () => {
    const db = databaseAt("0040_fuel_receipts");
    db.$client.exec(`
      insert into assets (id, kind, name, slug, qr_slug, serial_number, notes) values
        ('a1', 'device', 'Backofen', 'backofen', 'aaaaaaaaaa', 'SN-12 34', 'Links :::secret 4711 :::');
      insert into assets (id, kind, name, slug, qr_slug, serial_number, archived_at) values
        ('a2', 'device', 'Alt', 'alt', 'bbbbbbbbbb', 'SN-99 99', 1000);
      insert into assets (id, kind, name, slug, qr_slug) values ('v1', 'vehicle', 'Auto', 'auto', 'cccccccccc');
      insert into vehicle_details (asset_id, plate) values ('v1', 'ZH 000000');
    `);
    const refs = (q: string) =>
      db.$client
        .query("select ref from search_fts where search_fts match ?")
        .all(q)
        .map((row) => (row as { ref: string }).ref);
    expect(refs("sn1234")).toEqual([]);

    migrateDatabase(db);

    expect(rows(db, "select barcode from assets where id = 'a1'")).toEqual([
      { barcode: null },
    ]);
    expect(refs("sn1234")).toEqual(["a1"]);
    expect(refs("backofen")).toEqual(["a1"]);
    expect(refs("4711")).toEqual([]);
    expect(refs("sn9999")).toEqual([]);
    expect(refs("zh000000")).toEqual(["v1"]);

    // Saving a vehicle's plate rebuilds the row: the barcode stays in it.
    db.$client.exec("update assets set barcode = 'CODE-1' where id = 'v1'");
    db.$client.exec(
      "update vehicle_details set plate = 'ZH 111111' where asset_id = 'v1'",
    );
    expect(refs("code1")).toEqual(["v1"]);
    expect(refs("zh111111")).toEqual(["v1"]);
    db.$client.exec("delete from vehicle_details where asset_id = 'v1'");
    expect(refs("code1")).toEqual(["v1"]);
    expect(refs("zh111111")).toEqual([]);
  });

  it("run again on a database that is up to date without changing it", () => {
    const db = databaseAt("0014_cost_document_link_cleanup");
    migrateDatabase(db);
    const before = rows(
      db,
      "select hash from __drizzle_migrations order by id",
    );
    migrateDatabase(db);
    expect(
      rows(db, "select hash from __drizzle_migrations order by id"),
    ).toEqual(before);
  });
});
