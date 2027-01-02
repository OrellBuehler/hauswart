import { describe, expect, it, vi } from "vitest";
import { COST_CATEGORIES, type CostCategory } from "#lib/api/enums.ts";
import { ApiError } from "#lib/api/errors.ts";
import {
  CATEGORY_ORDERS,
  FREQUENT_CATEGORIES,
  groupCategories,
  loadRecentCategories,
  rankCategories,
} from "./categories";

const used = (bookId: string, ...categories: CostCategory[]) =>
  categories.map((category) => ({ bookId, category }));

describe("category ranking", () => {
  it("lists every category exactly once in both fixed orders", () => {
    for (const order of Object.values(CATEGORY_ORDERS)) {
      expect([...order].sort()).toEqual([...COST_CATEGORIES].sort());
    }
  });

  it("offers everyday spending first in a book without history and the apartment's costs first in a tax relevant one", () => {
    expect(rankCategories([]).slice(0, 3)).toEqual([
      "groceries",
      "household",
      "dining",
    ]);
    expect(rankCategories([], { taxRelevant: true }).slice(0, 3)).toEqual([
      "repair",
      "maintenance",
      "utilities",
    ]);
  });

  it("puts the most used first", () => {
    const ranked = rankCategories(
      used("b2", "dining", "dining", "dining", "gifts", "gifts", "health"),
      { bookId: "b2" },
    );
    expect(ranked.slice(0, 3)).toEqual(["dining", "gifts", "health"]);
    // the unused ones keep the fixed order behind them
    expect(ranked.slice(3, 6)).toEqual(["groceries", "household", "transport"]);
  });

  it("counts what was used in the book first, then in all books", () => {
    const history = [
      ...used("b1", "repair", "repair", "repair", "repair"),
      ...used("b2", "groceries", "dining"),
    ];
    expect(rankCategories(history, { bookId: "b2" }).slice(0, 3)).toEqual([
      "groceries",
      "dining",
      "repair",
    ]);
    expect(rankCategories(history, { bookId: "b1" })[0]).toBe("repair");
    // without a book only the total counts
    expect(rankCategories(history)[0]).toBe("repair");
  });

  it("takes the counts of the recent categories the server answers with", () => {
    const counted = [
      { bookId: "b1", category: "repair" as const, count: 4 },
      { bookId: "b2", category: "dining" as const, count: 3 },
      { bookId: "b2", category: "gifts" as const, count: 1 },
    ];
    expect(rankCategories(counted, { bookId: "b2" }).slice(0, 3)).toEqual([
      "dining",
      "gifts",
      "repair",
    ]);
    expect(rankCategories(counted, { bookId: "b1" })[0]).toBe("repair");
    // without a book only the total counts: 4 repairs beat 3 dinners
    expect(rankCategories(counted).slice(0, 2)).toEqual(["repair", "dining"]);
    // an entry without a count is one use, as before
    expect(
      rankCategories(
        [
          ...used("b2", "gifts"),
          { bookId: "b2", category: "dining", count: 2 },
        ],
        { bookId: "b2" },
      ).slice(0, 2),
    ).toEqual(["dining", "gifts"]);
  });

  it("breaks a tie by the total, then by the fixed order", () => {
    const history = [
      ...used("b1", "gifts", "gifts"),
      ...used("b2", "health", "travel"),
    ];
    // in b2 health and travel are tied at 1; gifts has none there but the most overall
    expect(rankCategories(history, { bookId: "b2" }).slice(0, 3)).toEqual([
      "health",
      "travel",
      "gifts",
    ]);
  });

  it("never drops or repeats a category", () => {
    const ranked = rankCategories(
      used("b1", "other", "other", "fuel", "mortgage_principal"),
      { bookId: "b1", taxRelevant: true },
    );
    expect([...ranked].sort()).toEqual([...COST_CATEGORIES].sort());
    expect(new Set(ranked).size).toBe(COST_CATEGORIES.length);
  });
});

describe("the categories in the picker", () => {
  const name = (category: CostCategory) =>
    category === "other" ? "Äpfel" : category;

  it("puts the most used first and the others in the order of their names", () => {
    const ranked = rankCategories(used("b1", "travel", "travel", "gifts"));
    const { frequent, others } = groupCategories(ranked, name, "de");
    expect(frequent).toEqual(ranked.slice(0, FREQUENT_CATEGORIES));
    expect(frequent.slice(0, 2)).toEqual(["travel", "gifts"]);
    // by the language's order: the umlaut stands with the plain letter
    expect(others[0]).toBe("other");
    expect(others.slice(1)).toEqual(others.slice(1).toSorted());
    expect([...frequent, ...others].toSorted()).toEqual(
      [...COST_CATEGORIES].toSorted(),
    );
  });
});

describe("loading the recent categories", () => {
  const rows = [
    { bookId: "b1", category: "repair", count: 4 },
    { bookId: "b2", category: "dining", count: 2 },
  ];
  const client = (answer: () => unknown) =>
    ({
      call: async () => answer(),
    }) as never;

  it("hands over the rows of the server", async () => {
    expect(
      await loadRecentCategories(
        client(() => ({ entriesPerBook: 100, items: rows })),
      ),
    ).toEqual(rows);
  });

  it("goes without when they cannot be read, so the picker keeps its fixed order", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      await loadRecentCategories(
        client(() => {
          throw new ApiError("internal", "boom", { status: 500 });
        }),
      ),
    ).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "recent categories unavailable",
      "internal",
    );
    expect(
      await loadRecentCategories(
        client(() => {
          throw new TypeError("Failed to fetch");
        }),
      ),
    ).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "recent categories unavailable",
      "TypeError",
    );
    warn.mockRestore();
  });
});
