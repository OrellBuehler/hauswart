import { afterEach, describe, expect, it, vi } from "vitest";
import { newImportForm, type ImportForm } from "./import-form";
import {
  IMPORT_MEMORY_FILES,
  forgetImportChoices,
  loadImportChoices,
  rememberImportChoices,
} from "./import-memory";

function storage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const refusing = {
  getItem: () => {
    throw new Error("storage refused");
  },
  setItem: () => {
    throw new Error("storage refused");
  },
  removeItem: () => {
    throw new Error("storage refused");
  },
};

const chosen = (): ImportForm => ({
  ...newImportForm("b1"),
  sheet: "Kosten",
  headerRow: 3,
  columns: { title: 2, notes: 1, payee: null },
  persons: {
    mode: "share",
    shareUnit: "amount",
    columns: [{ column: 4, role: "share", userId: "u1" }],
  },
  dateOrder: "dmy",
  decimalSeparator: ",",
  defaults: { bookId: "b1", paidByUserId: null, currency: "EUR" },
  categoryMap: { Znüni: "groceries" },
  personMap: { Pat: "u2" },
  seen: {
    categories: [{ text: "Znüni", count: 2 }],
    books: [],
    people: [{ text: "Pat", count: 1 }],
  },
  rowOverrides: { 7: "payment" },
  offset: 100,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the choices a file was booked with", () => {
  it("are nothing for a file never booked", () => {
    vi.stubGlobal("localStorage", storage());
    expect(loadImportChoices("u1", "abc")).toBeNull();
  });

  it("come back for the same file and person, from the first page", () => {
    vi.stubGlobal("localStorage", storage());
    rememberImportChoices("u1", "abc", chosen());
    expect(loadImportChoices("u1", "abc")).toEqual({ ...chosen(), offset: 0 });
    expect(loadImportChoices("u2", "abc")).toBeNull();
    expect(loadImportChoices("u1", "other")).toBeNull();
  });

  it("keep the newest files only", () => {
    const store = storage();
    vi.stubGlobal("localStorage", store);
    for (let i = 0; i <= IMPORT_MEMORY_FILES; i++) {
      rememberImportChoices("u1", `file${i}`, chosen());
    }
    expect(loadImportChoices("u1", "file0")).toBeNull();
    expect(
      loadImportChoices("u1", `file${IMPORT_MEMORY_FILES}`),
    ).not.toBeNull();
    rememberImportChoices("u1", "file1", newImportForm());
    expect(loadImportChoices("u1", "file1")).toEqual(newImportForm());
  });

  it("are forgotten on request", () => {
    vi.stubGlobal("localStorage", storage());
    rememberImportChoices("u1", "abc", chosen());
    forgetImportChoices("u1", "abc");
    expect(loadImportChoices("u1", "abc")).toBeNull();
  });

  it("are nothing when what is stored is not readable", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "localStorage",
      storage({
        "hauswart:cost-import:u1": JSON.stringify([
          { sha256: "abc", form: { columns: { nonsense: 1 } } },
        ]),
      }),
    );
    expect(loadImportChoices("u1", "abc")).toBeNull();
    vi.stubGlobal(
      "localStorage",
      storage({ "hauswart:cost-import:u1": "{not json" }),
    );
    expect(loadImportChoices("u1", "abc")).toBeNull();
  });

  it("are simply not kept by a browser that refuses storage", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("localStorage", refusing);
    rememberImportChoices("u1", "abc", chosen());
    forgetImportChoices("u1", "abc");
    expect(loadImportChoices("u1", "abc")).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
