import { describe, expect, it } from "vitest";
import { m } from "#lib/paraglide/messages.js";
import {
  hasReaction,
  hintMoreFilled,
  hintMoreInvalid,
  hintMoreSummary,
  type HintMoreInput,
} from "./form-more";

function fresh(over: Partial<HintMoreInput> = {}): HintMoreInput {
  return {
    pinned: false,
    guestVisible: false,
    entityId: "",
    fromState: "",
    toState: "",
    delayMinutes: undefined,
    notify: "all",
    ...over,
  };
}

describe("hintMoreFilled", () => {
  it("counts nothing for a new hint", () => {
    expect(hintMoreFilled(fresh())).toBe(0);
  });

  it("counts the switches and the reaction once", () => {
    expect(
      hintMoreFilled(
        fresh({
          pinned: true,
          guestVisible: true,
          entityId: "binary_sensor.example_door",
          toState: "on",
          delayMinutes: 5,
        }),
      ),
    ).toBe(3);
  });

  it("counts a reaction that is only started", () => {
    expect(hintMoreFilled(fresh({ delayMinutes: 0 }))).toBe(1);
    expect(hasReaction(fresh({ fromState: " " }))).toBe(false);
  });
});

describe("hintMoreSummary", () => {
  it("is empty without a complete reaction", () => {
    expect(hintMoreSummary(fresh())).toBe("");
    expect(hintMoreSummary(fresh({ entityId: "binary_sensor.x" }))).toBe("");
  });

  it("names the reaction and who is told", () => {
    const base = { entityId: "binary_sensor.example_door", toState: "on" };
    expect(hintMoreSummary(fresh({ ...base, notify: "assignee" }))).toBe(
      m.hint_reaction_summary({
        entity: base.entityId,
        to: "on",
        who: m.hint_reaction_notify_assignee(),
      }),
    );
    expect(hintMoreSummary(fresh({ ...base, notify: "custom" }))).toContain(
      m.hint_reaction_notify_custom(),
    );
  });
});

describe("hintMoreInvalid", () => {
  it.each(["pinned", "entityId", "fromState", "toState", "delayMinutes"])(
    "opens the section for %s",
    (key) => {
      expect(hintMoreInvalid({ [key]: "x" })).toBe(true);
    },
  );

  it.each(["title", "bodyMd", "kind"])("leaves it closed for %s", (key) => {
    expect(hintMoreInvalid({ [key]: "x" })).toBe(false);
  });
});
