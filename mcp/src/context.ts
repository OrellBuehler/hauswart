import type { ApiClient } from "../../src/lib/api/client";
import { isApiError } from "../../src/lib/api/errors";
import { endpoints } from "../../src/lib/api/registry";
import type { Scope } from "../../src/lib/api/scopes";
import type { Asset } from "../../src/lib/api/schemas/assets";
import type { CostBook } from "../../src/lib/api/schemas/cost-books";
import type { CostTag } from "../../src/lib/api/schemas/cost-tags";
import type { Household } from "../../src/lib/api/schemas/household";
import type { Room } from "../../src/lib/api/schemas/rooms";
import { todayIn } from "../../src/lib/dates";
import { plateKey } from "../../src/lib/vehicles/plate";
import { ToolError } from "./errors";
import { sameName as same } from "./names";
import { searchText } from "./search-text";

export interface Me {
  id: string;
  username: string;
  displayName: string | null;
  role: "admin" | "member";
}

/** A person of a cost entry: a household member (`id` is the user id) or, in a group book, somebody outside the household (the participant id). */
export interface Person {
  id: string;
  outside: boolean;
}

export interface ToolContext {
  api: ApiClient;
  me: Me;
  scopes: readonly Scope[];
  household: Household;
  /** Today in the household time zone, `YYYY-MM-DD`. */
  today(): string;
  now(): number;
  newKey(): string;
  /** Household members by id. Looked up on demand: people are added rarely, calls are cheap. */
  users(): Promise<Map<string, string>>;
  /** A room by id, slug or name. */
  resolveRoom(ref: string): Promise<Room>;
  /** An asset by id, name or, for a vehicle, plate (the API searches names, models, manufacturers and plates, not slugs). */
  resolveAsset(ref: string): Promise<Asset>;
  /** A household member by `me`, id, display name or username. */
  resolveUser(ref: string): Promise<string>;
  /** A cost book by id, slug or name, archived ones included. */
  resolveBook(ref: string): Promise<CostBook>;
  /** The book an entry without a book goes into. */
  defaultBook(): Promise<CostBook>;
  /**
   * A person of `book` by `me`, id, name or username: in a group book one of its people (members and people outside
   * the household), else a household member.
   */
  resolvePerson(ref: string, book?: CostBook): Promise<Person>;
  /** A cost tag by id or name (without regard to case). */
  resolveTag(ref: string): Promise<CostTag>;
}

export interface ContextOptions {
  api: ApiClient;
  me: Me;
  scopes: readonly Scope[];
  household: Household;
  now?: () => number;
  newKey?: () => string;
}

/** The refusal for a name that fits several: it lists them with their ids. */
export function ambiguous(
  kind: string,
  ref: string,
  names: string[],
): ToolError {
  return new ToolError(
    "invalid_request",
    `${kind} "${ref}" is ambiguous; use the id. Candidates: ${names.join(", ")}`,
  );
}

export function createContext(options: ContextOptions): ToolContext {
  const { api, me, scopes, household } = options;
  const now = options.now ?? (() => Date.now());

  /** The vehicle whose plate is `ref` (spaces, dashes and case do not matter), else the loose matches of the search. */
  async function byPlate(ref: string, loose: Asset[]): Promise<Asset[]> {
    const plate = plateKey(ref);
    if (plate === "") return loose;
    const { items } = await api.call(endpoints.assetsList, {
      query: { kind: "vehicle", limit: 200 },
    });
    const hits = items.filter(
      (v) => v.vehicle?.plate && plateKey(v.vehicle.plate) === plate,
    );
    return hits.length > 0 ? hits : loose;
  }

  async function allBooks(): Promise<CostBook[]> {
    const books: CostBook[] = [];
    let cursor: string | undefined;
    do {
      const page = await api.call(endpoints.costBooksList, {
        query: { cursor, limit: 200, includeArchived: "true" },
      });
      books.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return books;
  }

  const ctx: ToolContext = {
    api,
    me,
    scopes,
    household,
    now,
    today: () => todayIn(household.timezone, now()),
    newKey: options.newKey ?? (() => crypto.randomUUID()),

    async users() {
      const { items } = await api.call(endpoints.usersDirectory);
      return new Map(items.map((u) => [u.id, u.displayName]));
    },

    async resolveRoom(ref) {
      const rooms: Room[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.call(endpoints.roomsList, {
          query: { cursor, limit: 200 },
        });
        rooms.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      const hits = rooms.filter(
        (r) => r.id === ref || same(r.slug, ref) || same(r.name, ref),
      );
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) {
        throw ambiguous(
          "Room",
          ref,
          hits.map((r) => `${r.name} (${r.id})`),
        );
      }
      throw new ToolError(
        "not_found",
        `No room "${ref}". Known rooms: ${rooms.map((r) => r.name).join(", ") || "none"}.`,
      );
    },

    async resolveAsset(ref) {
      const search = searchText(
        "give the asset's id, name or, for a vehicle, plate",
        ref,
      );
      if (search.text.length <= 64) {
        try {
          return await api.call(endpoints.assetsGet, {
            params: { id: search.text },
          });
        } catch (err) {
          if (!isApiError(err) || err.code !== "not_found") throw err;
        }
      }
      const { items } = await api.call(endpoints.assetsList, {
        query: { q: search.q, limit: 50 },
      });
      const exact = items.filter(
        (a) => same(a.name, search.text) || same(a.slug, search.text),
      );
      // A plate is short: a reference that had to be cut is a name or nothing.
      const hits =
        exact.length > 0
          ? exact
          : search.cut
            ? []
            : await byPlate(search.text, items);
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) {
        throw ambiguous(
          "Asset",
          ref,
          hits.map((a) => `${a.name} (${a.id})`),
        );
      }
      throw new ToolError("not_found", `No asset matches "${ref}".`);
    },

    async resolveBook(ref) {
      const books = await allBooks();
      const hits = books.filter(
        (b) => b.id === ref || same(b.slug, ref) || same(b.name, ref),
      );
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) {
        throw ambiguous(
          "Cost book",
          ref,
          hits.map((b) => `${b.name} (${b.id})`),
        );
      }
      throw new ToolError(
        "not_found",
        `No cost book "${ref}". Known cost books: ${books.map((b) => b.name).join(", ") || "none"}.`,
      );
    },

    async defaultBook() {
      const book = (await allBooks()).find((b) => b.isDefault);
      if (!book)
        throw new ToolError("not_found", "There is no default cost book.");
      return book;
    },

    async resolveTag(ref) {
      const { items: tags } = await api.call(endpoints.costTagsList);
      const hits = tags.filter((t) => t.id === ref || same(t.name, ref));
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) {
        throw ambiguous(
          "Cost tag",
          ref,
          hits.map((t) => `${t.name} (${t.id})`),
        );
      }
      throw new ToolError(
        "not_found",
        `No cost tag "${ref}". Known cost tags: ${tags.map((t) => t.name).join(", ") || "none"}.`,
      );
    },

    async resolvePerson(ref, book) {
      const people = book?.group ? (book.participants ?? []) : [];
      if (people.length === 0) {
        return { id: await ctx.resolveUser(ref), outside: false };
      }
      const label = (p: (typeof people)[number]) =>
        `${p.name ?? p.id}${p.outside ? " (outside)" : ""}${p.archived ? " (archived)" : ""}`;
      const byId = people.filter((p) => p.id === ref);
      const hits = same("me", ref)
        ? people.filter((p) => p.userId === me.id)
        : byId.length > 0
          ? byId
          : people.filter((p) => same(p.name, ref));
      if (hits.length === 1) {
        return { id: hits[0].id, outside: hits[0].outside };
      }
      if (hits.length > 1) {
        throw ambiguous(
          "Person",
          ref,
          hits.map(
            (p) => `${p.name} (${p.outside ? "outside" : "member"}, ${p.id})`,
          ),
        );
      }
      throw new ToolError(
        "not_found",
        `No person "${ref}" in the cost book "${book?.name}". People: ${people.map(label).join(", ")}.`,
      );
    },

    async resolveUser(ref) {
      if (same("me", ref)) return me.id;
      const users = await ctx.users();
      if (users.has(ref)) return ref;
      const hits = [...users].filter(([, name]) => same(name, ref));
      if (hits.length === 1) return hits[0][0];
      if (hits.length > 1) {
        throw ambiguous(
          "User",
          ref,
          hits.map(([id, name]) => `${name} (${id})`),
        );
      }
      throw new ToolError(
        "not_found",
        `No household member "${ref}". Members: ${[...users.values()].join(", ")}.`,
      );
    },
  };
  return ctx;
}
