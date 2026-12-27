import { describe, expect, it } from "vitest";
import { createTestFetch } from "#lib/testing/api.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { outcome } from "#lib/testing/outcome.ts";
import { load } from "./+page";

const run = (path: string) =>
  outcome(() =>
    load({
      fetch: createTestFetch(),
      url: new URL(path, "http://localhost"),
    } as never),
  );

describe("login page load", () => {
  useTestDB();

  it("redirects to setup while no user exists", async () => {
    expect(await run("/login")).toEqual({
      type: "redirect",
      status: 303,
      location: "/setup",
    });
  });

  it("returns the safe redirect target once users exist", async () => {
    await createTestUser();
    expect(await run("/login?redirectTo=/tasks")).toEqual({
      type: "return",
      value: { redirectTo: "/tasks" },
    });
    expect(await run("/login?redirectTo=//evil.example")).toEqual({
      type: "return",
      value: { redirectTo: "/" },
    });
  });
});
