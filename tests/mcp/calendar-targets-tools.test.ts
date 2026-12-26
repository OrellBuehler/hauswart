import { describe, expect, it } from "vitest";
import { createCaller } from "#lib/testing/api.ts";
import { loginTestUser } from "#lib/testing/auth.ts";
import {
  addTarget,
  connectCalendarSystem,
  useFakeCalendars,
} from "#lib/testing/fake-calendars.ts";
import { send, useMcp } from "./harness.ts";

describe("calendar target tools", () => {
  const mcp = useMcp();
  const fake = useFakeCalendars();

  it("lists the calendars hauswart pushes into, with their health and what they allow", async () => {
    const { ok, anna } = await mcp.connect({ scopes: ["read"] });
    await connectCalendarSystem({});
    const admin = createCaller({ session: loginTestUser(anna).token });
    const target = await addTarget(admin, fake, {
      kinds: ["appointments", "warranty_ends"],
      capabilities: {
        create: true,
        update: false,
        delete: true,
        alarms: false,
      },
    });
    const starts = Date.now() + 2 * 86_400_000;
    await send(anna, "POST", "/api/v1/appointments", {
      title: "Kaminfeger",
      startsAt: new Date(starts).toISOString(),
      endsAt: new Date(starts + 3_600_000).toISOString(),
    });
    await send(anna, "POST", `/api/v1/calendar-targets/${target.id}/sync`);

    const reply = await ok("list_calendar_targets");
    expect(reply.targets).toEqual([
      {
        id: target.id,
        name: "Name of calendar.example_household",
        provider: "homeassistant",
        level: "household",
        calendar: "calendar.example_household",
        calendarName: "Name of calendar.example_household",
        enabled: true,
        kinds: ["appointments", "warranty_ends"],
        status: "ok",
        lastOkAt: expect.any(String),
        nextAttemptAt: expect.any(String),
        events: 1,
        canCreate: true,
        canUpdate: false,
        canDelete: true,
      },
    ]);
  });

  it("says so when there are none", async () => {
    const { call } = await mcp.connect({ scopes: ["read"] });
    const reply = await call("list_calendar_targets");
    expect(reply.summary).toBe("0 calendar targets.");
    expect(reply.json).toEqual({ targets: [] });
  });
});
