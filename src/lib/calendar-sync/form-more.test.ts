import { describe, expect, it } from "vitest";
import { defaultDraft, type TargetDraft } from "./form";
import { targetMore, targetMoreInvalid } from "./form-more";

const more = (
  over: Partial<TargetDraft> = {},
  rest: { level?: "household" | "user"; alarms?: boolean } = {},
) =>
  targetMore({
    draft: { ...defaultDraft("de"), ...over },
    level: rest.level ?? "user",
    alarms: rest.alarms ?? true,
    locale: "de",
  });

describe("targetMore", () => {
  it("holds nothing in a fresh form and names what the calendar shows", () => {
    expect(more()).toEqual({
      filled: 0,
      summary: "Ganztägig, im Kalender gelöscht: wieder anlegen",
    });
  });

  it("counts what differs from a new target", () => {
    expect(
      more({
        scope: "all",
        timedMode: "timed",
        alarmOn: true,
        titlePrefix: "hauswart: ",
        onRemoteDelete: "forget",
        locale: "en",
      }),
    ).toEqual({
      filled: 6,
      summary: "Mit Uhrzeit, im Kalender gelöscht: vergessen",
    });
  });

  it("ignores the scope of a household calendar and an alarm the calendar cannot keep", () => {
    expect(
      more(
        { scope: "all", alarmOn: true },
        { level: "household", alarms: false },
      ).filled,
    ).toBe(0);
  });

  it("does not count a blank prefix", () => {
    expect(more({ titlePrefix: "  " }).filled).toBe(0);
  });
});

describe("targetMoreInvalid", () => {
  it("opens for an error inside, also one the server reports", () => {
    expect(targetMoreInvalid({ dueTime: "keine Zeit" })).toBe(true);
    expect(targetMoreInvalid({ alarmMinutes: "zu gross" })).toBe(true);
    expect(targetMoreInvalid({ titlePrefix: "zu lang" })).toBe(true);
  });

  it("stays closed for the essentials or an empty message", () => {
    expect(
      targetMoreInvalid({ remoteCalendarId: "x", name: "y", kinds: "z" }),
    ).toBe(false);
    expect(targetMoreInvalid({ scope: undefined })).toBe(false);
  });
});
