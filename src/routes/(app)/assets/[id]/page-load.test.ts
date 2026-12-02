import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "#lib/api/errors.ts";

const state = vi.hoisted(() => ({
  kind: "vehicle",
  ids: [] as string[],
  failWith: null as unknown,
}));

vi.mock("#lib/api/client.ts", () => ({
  createApiClient: () => ({
    call: async (endpoint: { id: string }) => {
      state.ids.push(endpoint.id);
      if (state.failWith) throw state.failWith;
      if (endpoint.id === "householdGet") {
        return { timezone: "Europe/Zurich", currency: "CHF" };
      }
      if (endpoint.id === "assetsGet") {
        return { id: "thing-1", name: "Testding", kind: state.kind };
      }
      return { items: [], nextCursor: null };
    },
  }),
}));

import { load } from "./+page";

function pageEvent(address: string) {
  const url = new URL(address);
  return {
    fetch: (() => {
      throw new Error("the API client is replaced in this test");
    }) as unknown as typeof fetch,
    params: { id: "thing-1" },
    url,
    untrack: <T>(fn: () => T): T => fn(),
  } as unknown as Parameters<typeof load>[0];
}

describe("the old address of an asset", () => {
  beforeEach(() => {
    state.kind = "vehicle";
    state.ids = [];
    state.failWith = null;
  });

  it("forwards a vehicle to its Garage page", async () => {
    await expect(
      load(pageEvent("http://localhost/assets/thing-1")),
    ).rejects.toMatchObject({ status: 307, location: "/garage/thing-1" });
  });

  it("keeps the query of the old address, the setup dialog and the part", async () => {
    await expect(
      load(pageEvent("http://localhost/assets/thing-1?termine=1")),
    ).rejects.toMatchObject({
      status: 307,
      location: "/garage/thing-1?termine=1",
    });
    await expect(
      load(pageEvent("http://localhost/assets/thing-1?part=service")),
    ).rejects.toMatchObject({
      status: 307,
      location: "/garage/thing-1?part=service",
    });
  });

  it("reads nothing else of a vehicle before it forwards", async () => {
    await expect(
      load(pageEvent("http://localhost/assets/thing-1")),
    ).rejects.toMatchObject({ status: 307 });
    expect(state.ids).toEqual(["assetsGet"]);
  });

  it("keeps a device where it is", async () => {
    state.kind = "device";
    const data = await load(
      pageEvent("http://localhost/assets/thing-1?part=tires"),
    );
    expect(data).toMatchObject({ asset: { id: "thing-1", kind: "device" } });
  });

  it("keeps a plant where it is", async () => {
    state.kind = "plant";
    const data = await load(pageEvent("http://localhost/assets/thing-1"));
    expect(data).toMatchObject({ asset: { kind: "plant" } });
  });

  it("stays a 404 for an asset that is not there", async () => {
    state.failWith = new ApiError("not_found", "Not found", { status: 404 });
    await expect(
      load(pageEvent("http://localhost/assets/thing-1")),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("sends a person with an expired session back to the asset", async () => {
    state.failWith = new ApiError("unauthenticated", "Sign in", {
      status: 401,
    });
    await expect(
      load(pageEvent("http://localhost/assets/thing-1")),
    ).rejects.toMatchObject({
      location: `/login?redirectTo=${encodeURIComponent("/assets/thing-1")}`,
    });
  });
});
