import { appendFileSync } from "node:fs";
import { join } from "node:path";

const file = join(process.env.GOLDEN_OUT ?? "/tmp", `${process.pid}.jsonl`);

/** Values JSON does not have, marked so the Go side can tell. What no request or row can hold ends the recording of the call. */
function plain(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (
    typeof value === "function" ||
    typeof value === "symbol" ||
    value === "__proto__" ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    throw new TypeError("not data");
  }
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return { $date: value.getTime() };
  if (value instanceof Map) {
    return { $map: [...value].map(([k, v]) => [plain(k), plain(v)]) };
  }
  if (value instanceof Set) return { $set: [...value].map(plain) };
  if (value instanceof RegExp) return { $regexp: value.source };
  if (value instanceof Uint8Array) {
    return { $bytes: Buffer.from(value).toString("base64") };
  }
  if (value instanceof Error) {
    return { $error: value.name, message: value.message };
  }
  if (Array.isArray(value)) return value.map((v) => plain(v) ?? null);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = plain(v);
  }
  return out;
}

const TIME_ZONE = "Europe/Zurich";

interface Client {
  query(sql: string): { all(): Record<string, unknown>[] };
}

/** The database behind the first argument of a service (a context with a `db`, or the database itself). */
function clientOf(first: unknown): Client | null {
  const holder = first as {
    db?: { $client?: Client };
    $client?: Client;
  } | null;
  return holder?.db?.$client ?? holder?.$client ?? null;
}

const TABLES = `select name from sqlite_schema where type = 'table' and name not glob 'sqlite_*' and name not glob '__*'
  and name not like '%_fts%' and name <> 'search_vocab' order by name`;
let tables: string[] | null = null;

let triggers: number | null = null;

/** Whether a test made its own trigger to have a statement fail, which the replay does not know about. */
function sabotaged(client: Client): boolean {
  const { n } = client
    .query("select count(*) as n from sqlite_schema where type = 'trigger'")
    .all()[0] as { n: number };
  triggers ??= n;
  return n > triggers;
}

type Rows = Record<string, string>;

/** Every table that has rows, as JSON, without the columns that are null. */
function dump(client: Client): Rows {
  tables ??= client
    .query(TABLES)
    .all()
    .map((t) => t.name as string);
  const out: Rows = {};
  for (const table of tables) {
    const rows = client.query(`select * from "${table}" order by rowid`).all();
    if (rows.length === 0) continue;
    out[table] = JSON.stringify(
      rows.map((row) =>
        Object.fromEntries(
          Object.entries(row)
            .filter(([, v]) => v !== null)
            .map(([k, v]) => [k, plain(v)]),
        ),
      ),
    );
  }
  return out;
}

const joined = (rows: Rows) =>
  `{${Object.entries(rows)
    .map(([table, text]) => `"${table}":${text}`)
    .join(",")}}`;

/** The tables that changed, as they are now. */
function changed(before: Rows, after: Rows): Rows {
  const out: Rows = {};
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (before[table] !== after[table]) out[table] = after[table] ?? "[]";
  return out;
}

export function golden<T extends (...args: never[]) => unknown>(
  module: string,
  name: string,
  fn: T,
): T {
  return ((...args: never[]) => {
    let given: string | null = null;
    // The replay runs in the time zone of the tests.
    if ((process.env.HAUSWART_TZ ?? TIME_ZONE) !== TIME_ZONE)
      return fn(...args);
    const client = clientOf(args[0]);
    if (client && sabotaged(client)) return fn(...args);
    const before = client && dump(client);
    try {
      const data: unknown[] = client ? args.slice(1) : args;
      given = JSON.stringify(data.map((a) => plain(a) ?? null));
    } catch {
      return fn(...args);
    }
    const write = (answer: Record<string, unknown>) => {
      let text: string;
      try {
        text = JSON.stringify(answer);
      } catch {
        return;
      }
      let state = "";
      if (client && before) {
        const { now } = args[0] as { now?: number };
        state = `"now":${now ?? Date.now()},"before":${joined(before)},"after":${joined(changed(before, dump(client)))},`;
      }
      appendFileSync(
        file,
        `{"module":${JSON.stringify(module)},"fn":"${name}",${state}"args":${given},${text.slice(1)}\n`,
      );
    };
    const failed = (e: unknown) => {
      const { code, details } = e as { code?: unknown; details?: unknown };
      write({
        throws:
          e instanceof Error
            ? { name: e.name, message: e.message, code, details }
            : {},
      });
    };
    const ok = (result: unknown) => {
      try {
        write({ out: plain(result) ?? null });
      } catch {
        // An answer that is no data (a class with methods) is not written down.
      }
    };
    let result: unknown;
    try {
      result = fn(...args);
    } catch (e) {
      failed(e);
      throw e;
    }
    if (result instanceof Promise) {
      return result.then(
        (r: unknown) => (ok(r), r),
        (e: unknown) => {
          failed(e);
          throw e;
        },
      );
    }
    ok(result);
    return result;
  }) as T;
}
