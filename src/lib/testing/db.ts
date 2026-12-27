import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { afterEach, beforeEach } from "vitest";
import * as schema from "../../../drizzle/schema.ts";
import { openSharedDatabase } from "./go-server.ts";

export * from "../../../drizzle/schema.ts";

export type DB = ReturnType<typeof drizzle<typeof schema>>;

let current: DB | null = null;

export function openDatabase(path: string): DB {
  const client = new Database(path, { create: true, strict: true });
  client.exec("PRAGMA foreign_keys = ON;");
  client.exec("PRAGMA busy_timeout = 5000;");
  return drizzle({ client, schema });
}

/** The database of the test that runs, the one the server under test works on. */
export function getDB(): DB {
  if (!current) throw new Error("useTestDB: no database outside a test");
  return current;
}

/**
 * Call once at the top level of a test file (or inside a describe).
 * Every test gets a fresh database with all migrations applied, open here and in the server. Usage:
 *
 *   const ctx = useTestDB();
 *   it("...", () => { const db = ctx.db; ... });
 */
export function useTestDB(): { readonly db: DB } {
  beforeEach(async () => {
    current = openDatabase(await openSharedDatabase());
  });
  afterEach(() => {
    current?.$client.close();
    current = null;
  });
  return {
    get db() {
      return getDB();
    },
  };
}
