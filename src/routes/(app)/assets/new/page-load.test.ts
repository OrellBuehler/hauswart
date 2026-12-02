import { beforeEach, describe, expect, it, vi } from "vitest";

type Query = Record<string, unknown>;

const state = vi.hoisted(() => ({
  vehicles: [] as { id: string; name: string; archivedAt: string | null }[],
  calls: [] as { id: string; query: Record<string, unknown> }[],
}));

vi.mock("#lib/api/client.ts", () => ({
  createApiClient: () => ({
    call: async (endpoint: { id: string }, input?: { query?: Query }) => {
      state.calls.push({ id: endpoint.id, query: input?.query ?? {} });
      if (endpoint.id === "householdGet") {
        return { timezone: "Europe/Zurich", currency: "CHF" };
      }
      if (endpoint.id === "assetsList") {
        return { items: state.vehicles, nextCursor: null };
      }
      return { items: [], nextCursor: null };
    },
  }),
}));

import { load } from "./+page";

function pageEvent(search: string) {
  return {
    fetch: (() => {
      throw new Error("the API client is replaced in this test");
    }) as unknown as typeof fetch,
    url: new URL(`http://localhost/assets/new${search}`),
  } as unknown as Parameters<typeof load>[0];
}

const read = async (search: string) =>
  (await load(pageEvent(search))) as unknown as {
    kind: string;
    parent: { id: string; name: string } | null;
    cars: { id: string }[];
  };

describe("the form for a new asset", () => {
  beforeEach(() => {
    state.calls = [];
    state.vehicles = [
      { id: "car-1", name: "Estate", archivedAt: null },
      {
        id: "car-2",
        name: "Old coupe",
        archivedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
  });

  it("reads every vehicle, archived ones included, for the picker", async () => {
    const data = await read("");
    expect(state.calls.filter((call) => call.id === "assetsList")).toEqual([
      {
        id: "assetsList",
        query: { limit: 200, kind: "vehicle", includeArchived: "true" },
      },
    ]);
    expect(data.cars.map((car) => car.id)).toEqual(["car-1", "car-2"]);
    expect(data.parent).toBeNull();
  });

  it("starts as an accessory of the vehicle in ?vehicle=", async () => {
    expect((await read("?vehicle=car-1")).parent).toEqual({
      id: "car-1",
      name: "Estate",
    });
  });

  it("accepts an archived vehicle, which keeps its accessories", async () => {
    expect((await read("?vehicle=car-2")).parent?.id).toBe("car-2");
  });

  it("ignores an id that is no vehicle of the household", async () => {
    expect((await read("?vehicle=nope")).parent).toBeNull();
    expect((await read("?vehicle=")).parent).toBeNull();
  });

  it("ignores ?vehicle= for a new vehicle, which has no parent", async () => {
    const data = await read("?kind=vehicle&vehicle=car-1");
    expect(data.kind).toBe("vehicle");
    expect(data.parent).toBeNull();
  });

  it("keeps the kind of the query next to the vehicle", async () => {
    const data = await read("?kind=plant&vehicle=car-1");
    expect(data.kind).toBe("plant");
    expect(data.parent?.id).toBe("car-1");
  });
});
