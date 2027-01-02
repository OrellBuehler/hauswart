import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "#lib/api/errors.ts";

const state = vi.hoisted(() => ({ failBooks: null as unknown }));
const book = { id: "b1", name: "Wohnung", archivedAt: null };

vi.mock("#lib/api/client.ts", () => ({
  createApiClient: () => ({
    call: async (endpoint: { id: string }) => {
      switch (endpoint.id) {
        case "householdGet":
          return {
            timezone: "Europe/Zurich",
            currency: "CHF",
            settings: { dueSoonDays: 3 },
          };
        case "costBooksList":
          if (state.failBooks) throw state.failBooks;
          return { items: [book], nextCursor: null };
        case "assetsList":
          return {
            items: [
              { id: "a1", name: "Waschmaschine", archivedAt: null },
              { id: "a2", name: "Alter Ofen", archivedAt: "2026-01-01" },
            ],
            nextCursor: null,
          };
        default:
          return { items: [], nextCursor: null };
      }
    },
  }),
}));

import { load } from "./+page";

const open = async (address: string) =>
  (await load({
    fetch: (() => {
      throw new Error("the API client is replaced in this test");
    }) as unknown as typeof fetch,
    url: new URL(address, "http://localhost"),
  } as unknown as Parameters<typeof load>[0])) as Record<string, unknown>;

describe("loading the form for a receipt", () => {
  beforeEach(() => void (state.failBooks = null));

  it("hands over the books, the devices in use and the day", async () => {
    const data = await open("/costs/receipts/new");
    expect(data.books).toEqual([book]);
    expect((data.assets as { id: string }[]).map((a) => a.id)).toEqual(["a1"]);
    expect(data.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("sends a signed-out session to the login page and back to the same receipt", async () => {
    state.failBooks = new ApiError("unauthenticated", "no", { status: 401 });
    await expect(
      open("/costs/receipts/new?kind=fuel&asset=a1"),
    ).rejects.toMatchObject({
      status: 303,
      location:
        "/login?redirectTo=%2Fcosts%2Freceipts%2Fnew%3Fkind%3Dfuel%26asset%3Da1",
    });
  });
});
