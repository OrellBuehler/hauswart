import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "#lib/api/errors.ts";

type Query = Record<string, unknown>;
type Call = { id: string; query: Query };

const state = vi.hoisted(() => ({
  kind: "vehicle",
  accessories: [] as { id: string; name: string; parentAssetId: string }[],
  calls: [] as { id: string; query: Record<string, unknown> }[],
  failWith: null as unknown,
  /** What `GET /assets/{id}/vehicle` says of the 3D model: absent (a server from before), null or a summary. */
  summary: undefined as unknown,
  /** What `GET .../vehicle/model` does: answers this, or throws it when it is an error. */
  model: null as unknown,
}));

vi.mock("#lib/api/client.ts", () => ({
  createApiClient: () => ({
    call: async (endpoint: { id: string }, input?: { query?: Query }) => {
      if (state.failWith) throw state.failWith;
      state.calls.push({ id: endpoint.id, query: input?.query ?? {} });
      switch (endpoint.id) {
        case "householdGet":
          return { timezone: "Europe/Zurich", currency: "CHF" };
        case "assetsGet":
          return { id: "car-1", name: "Testwagen", kind: state.kind };
        case "usersDirectory":
        case "costsList":
        case "assetServiceLogList":
          return { items: [], nextCursor: null };
        case "assetsList":
          return { items: state.accessories, nextCursor: null };
        case "vehiclesGet":
          return state.summary === undefined ? {} : { model: state.summary };
        case "vehicleModelGet":
          if (state.model instanceof Error) throw state.model;
          return state.model;
        case "vehicleStats":
          return {};
        default:
          return { items: [], nextCursor: null };
      }
    },
  }),
}));

import { load } from "./+page";

/**
 * The address as SvelteKit hands it to `load`: what is touched outside `untrack` counts as read (any part of it
 * makes SvelteKit run the load again for a new query).
 */
function pageEvent(address: string) {
  const real = new URL(address);
  const read: string[] = [];
  let untracked = false;
  const url = {
    get pathname() {
      if (!untracked) read.push("pathname");
      return real.pathname;
    },
    get search() {
      read.push("search");
      return real.search;
    },
    get href() {
      read.push("href");
      return real.href;
    },
    searchParams: {
      get: (name: string) => {
        read.push(`searchParams.get(${name})`);
        return real.searchParams.get(name);
      },
    },
  };
  const event = {
    fetch: (() => {
      throw new Error("the API client is replaced in this test");
    }) as unknown as typeof fetch,
    params: { id: "car-1" },
    url,
    untrack: <T>(fn: () => T): T => {
      const before = untracked;
      untracked = true;
      try {
        return fn();
      } finally {
        untracked = before;
      }
    },
  };
  return { event: event as unknown as Parameters<typeof load>[0], read };
}

const calls = (id: string): Call[] => state.calls.filter((c) => c.id === id);

describe("loading a car of the Garage", () => {
  beforeEach(() => {
    state.kind = "vehicle";
    state.accessories = [];
    state.calls = [];
    state.failWith = null;
    state.summary = undefined;
    state.model = null;
  });

  it("reads nothing of the address outside untrack, so a change of part fetches nothing", async () => {
    const { event, read } = pageEvent(
      "http://localhost/garage/car-1?part=tires&termine=1",
    );
    await load(event);
    expect(read).toEqual([]);
  });

  it("answers with the car, its details and the latest bills", async () => {
    const { event } = pageEvent("http://localhost/garage/car-1");
    const data = (await load(event)) as Record<string, unknown>;
    expect(data).toMatchObject({
      asset: { id: "car-1", kind: "vehicle" },
      timeZone: "Europe/Zurich",
      currency: "CHF",
      bills: [],
    });
    expect(data).toHaveProperty("vehicle");
    expect(data).toHaveProperty("appointments");
    expect(data).toHaveProperty("serviceLog");
  });

  it("asks for the car's own cost entries only, a few of them", async () => {
    const { event } = pageEvent("http://localhost/garage/car-1");
    await load(event);
    expect(calls("costsList")).toEqual([
      { id: "costsList", query: { assetId: "car-1", limit: 5 } },
    ]);
  });

  it("lists the accessories of the car, the archived ones too, and hands them to the page", async () => {
    state.accessories = [
      { id: "box-1", name: "Dachbox", parentAssetId: "car-1" },
    ];
    const { event } = pageEvent("http://localhost/garage/car-1");
    const data = (await load(event)) as Record<string, unknown>;
    expect(calls("assetsList")).toEqual([
      {
        id: "assetsList",
        query: {
          limit: 200,
          parentAssetId: "car-1",
          includeArchived: "true",
        },
      },
    ]);
    expect(data.accessories).toEqual(state.accessories);
  });

  it("answers with no accessories for a car that has none", async () => {
    const { event } = pageEvent("http://localhost/garage/car-1");
    const data = (await load(event)) as Record<string, unknown>;
    expect(data.accessories).toEqual([]);
  });

  it("reads the statistics of all time and of the year", async () => {
    const { event } = pageEvent("http://localhost/garage/car-1");
    await load(event);
    const queries = calls("vehicleStats").map((c) => c.query);
    expect(queries).toHaveLength(2);
    expect(queries).toContainEqual({});
    expect(queries).toContainEqual({ year: expect.any(Number) });
  });

  it("reads the 3D model only when the details say the car has one", async () => {
    for (const summary of [undefined, null]) {
      state.summary = summary;
      state.calls = [];
      const { event } = pageEvent("http://localhost/garage/car-1");
      const data = (await load(event)) as { vehicle: { model: unknown } };
      expect(calls("vehicleModelGet")).toEqual([]);
      expect(data.vehicle.model).toBeNull();
    }
  });

  it("hands the 3D model of a car that has one to the page", async () => {
    const model = {
      filename: "car.glb",
      nodes: ["Body", "Wheel_FL"],
      parts: { wheels: ["Wheel_FL"] },
    };
    state.summary = { filename: "car.glb", size: 10, updatedAt: "x" };
    state.model = model;
    const { event } = pageEvent("http://localhost/garage/car-1?part=tires");
    const data = (await load(event)) as { vehicle: { model: unknown } };
    expect(calls("vehicleModelGet")).toHaveLength(1);
    expect(data.vehicle.model).toEqual(model);
  });

  it("takes a model that is gone by then as none, and a failing read as a model that could not be loaded", async () => {
    state.summary = { filename: "car.glb", size: 10, updatedAt: "x" };
    state.model = new ApiError("not_found", "Not found", { status: 404 });
    const first = pageEvent("http://localhost/garage/car-1");
    const data = (await load(first.event)) as {
      vehicle: { model: unknown; modelFailed: boolean };
    };
    expect(data.vehicle.model).toBeNull();
    expect(data.vehicle.modelFailed).toBe(false);

    // the page still loads: only the stage says the model is not there, and offers to try again
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const failure of [
      new ApiError("internal", "Boom", { status: 500 }),
      new ApiError("rate_limited", "Slow down", { status: 429 }),
      new TypeError("Failed to fetch"),
    ]) {
      state.model = failure;
      const again = pageEvent("http://localhost/garage/car-1");
      const result = (await load(again.event)) as {
        vehicle: { model: unknown; modelFailed: boolean };
        asset: { id: string };
      };
      expect(result.asset.id).toBe("car-1");
      expect(result.vehicle.model).toBeNull();
      expect(result.vehicle.modelFailed).toBe(true);
    }
  });

  it("still sends a person with an expired session to sign in when the model read is the one that says so", async () => {
    state.summary = { filename: "car.glb", size: 10, updatedAt: "x" };
    state.model = new ApiError("unauthenticated", "Sign in", { status: 401 });
    const { event } = pageEvent("http://localhost/garage/car-1");
    await expect(load(event)).rejects.toMatchObject({ status: 303 });
  });

  it("has no page for an asset of another kind", async () => {
    state.kind = "device";
    const { event } = pageEvent("http://localhost/garage/car-1");
    await expect(load(event)).rejects.toMatchObject({ status: 404 });
  });

  it("turns the 404 of the reads only a vehicle has into the page's own 404", async () => {
    state.failWith = new ApiError("not_found", "Not found", { status: 404 });
    const { event } = pageEvent("http://localhost/garage/car-1");
    await expect(load(event)).rejects.toMatchObject({ status: 404 });
  });

  it("sends a person with an expired session back to the car", async () => {
    state.failWith = new ApiError("unauthenticated", "Sign in", {
      status: 401,
    });
    const { event } = pageEvent("http://localhost/garage/car-1?part=papers");
    await expect(load(event)).rejects.toMatchObject({
      status: 303,
      location: `/login?redirectTo=${encodeURIComponent("/garage/car-1")}`,
    });
  });
});
