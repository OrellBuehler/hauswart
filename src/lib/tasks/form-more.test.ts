import { describe, expect, it } from "vitest";
import { formatDate } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  taskMoreFilled,
  taskMoreInvalid,
  taskMoreSummary,
  triggerHasMore,
  triggerMoreFilled,
  triggerStartSummary,
  type TaskMoreInput,
} from "./form-more";

const today = "2026-11-21";

function fresh(over: Partial<TaskMoreInput> = {}): TaskMoreInput {
  return {
    description: "",
    category: "maintenance",
    priority: "normal",
    effort: undefined,
    expectedCost: "",
    roomId: "",
    notifyMode: "assignee",
    graceDays: 0,
    dueSoonDays: undefined,
    preparations: 0,
    assignMode: "none",
    trigger: { type: "interval", anchor: "completion", startDate: today },
    ...over,
  };
}

describe("taskMoreSummary", () => {
  it("says when a new task starts and who is reminded without a person", () => {
    const text = taskMoreSummary(fresh(), today);
    expect(text).toBe(
      `${m.task_more_summary_start({ date: m.task_more_summary_today() })} · ${m.task_more_summary_notify_all()}`,
    );
  });

  it("names a later first date and drops the reminder line once someone is responsible", () => {
    const text = taskMoreSummary(
      fresh({
        assignMode: "fixed",
        trigger: { type: "interval", startDate: "2027-01-12" },
      }),
      today,
    );
    expect(text).toBe(
      m.task_more_summary_start({ date: formatDate("2027-01-12") }),
    );
  });

  it("says nothing about a first date in the past", () => {
    const input = fresh({
      assignMode: "rotate",
      trigger: { type: "interval", startDate: "2026-01-01" },
    });
    expect(taskMoreSummary(input, today)).toBe("");
  });

  it("is quiet when everyone is notified on purpose", () => {
    expect(
      taskMoreSummary(
        fresh({
          notifyMode: "all",
          trigger: { type: "one_off" },
        }),
        today,
      ),
    ).toBe("");
  });
});

describe("triggerStartSummary", () => {
  it("names the beginning of a calendar rule", () => {
    expect(
      triggerStartSummary({ type: "calendar", startDate: today }, today),
    ).toBe(m.task_more_summary_begin({ date: m.task_more_summary_today() }));
    expect(
      triggerStartSummary({ type: "calendar", startDate: "2026-12-01" }, today),
    ).toBe(m.task_more_summary_begin({ date: formatDate("2026-12-01") }));
  });

  it.each(["min_per_period", "one_off", "warranty", "counter_delta"])(
    "has no start for %s",
    (type) => {
      expect(triggerStartSummary({ type, startDate: today }, today)).toBe("");
    },
  );
});

describe("taskMoreFilled", () => {
  it("counts nothing for a new task", () => {
    expect(taskMoreFilled(fresh(), today)).toBe(0);
  });

  it("counts every field that is not its default once, the preparations as one", () => {
    const input = fresh({
      description: "Alle drei Monate",
      category: "filter",
      priority: "high",
      effort: 20,
      expectedCost: "120",
      roomId: "r1",
      notifyMode: "all",
      graceDays: 2,
      dueSoonDays: 10,
      preparations: 2,
    });
    expect(taskMoreFilled(input, today)).toBe(10);
  });

  it("does not count blanks, a zero grace or a first date of today", () => {
    expect(
      taskMoreFilled(
        fresh({ description: "   ", graceDays: 0, dueSoonDays: undefined }),
        today,
      ),
    ).toBe(0);
  });

  it("adds what the rhythm holds in detail", () => {
    const input = fresh({
      trigger: {
        type: "interval",
        anchor: "schedule",
        startDate: "2026-12-01",
        seasons: [{}],
      },
    });
    expect(taskMoreFilled(input, today)).toBe(3);
  });
});

describe("triggerMoreFilled", () => {
  it.each([
    ["an interval at its defaults", { type: "interval", startDate: today }, 0],
    [
      "an interval with a rule",
      { type: "interval", startDate: today, autoComplete: [{}] },
      1,
    ],
    [
      "a calendar rule starting later",
      { type: "calendar", startDate: "2026-12-01" },
      1,
    ],
    [
      "a warranty with both extras",
      { type: "warranty", extendedUntil: "2030-01-01", leadDays: 14 },
      2,
    ],
    ["a warranty with a lead of zero", { type: "warranty", leadDays: 0 }, 1],
    [
      "a counter with the time limit",
      { type: "counter_delta", orEvery: { every: 12, unit: "month" } },
      1,
    ],
    [
      "a counter with the older reset shorthand",
      { type: "counter_delta", autoCompleteOnReset: { minDrop: 5 } },
      1,
    ],
    [
      "a state condition with an estimate",
      { type: "state_condition", estimateFrom: { entityId: "x" } },
      1,
    ],
    [
      "a calendar from Home Assistant with a match",
      { type: "ha_calendar", summaryMatch: "Filter" },
      1,
    ],
    [
      "a calendar from Home Assistant with a blank match",
      { type: "ha_calendar", summaryMatch: "  " },
      0,
    ],
    ["a one-off date", { type: "one_off", autoComplete: [{}] }, 0],
  ])("counts %s", (_, trigger, expected) => {
    expect(triggerMoreFilled(trigger, today)).toBe(expected);
  });

  it("has fields for every type but a one-off date and a managed bill", () => {
    expect(triggerHasMore({ type: "interval" })).toBe(true);
    expect(triggerHasMore({ type: "min_per_period" })).toBe(true);
    expect(triggerHasMore({ type: "one_off" })).toBe(false);
    expect(triggerHasMore({ type: "kept_bill" })).toBe(false);
  });
});

describe("taskMoreInvalid", () => {
  it.each([
    "descriptionMd",
    "category",
    "effortMinutes",
    "roomId",
    "notifyMode",
    "graceDays",
    "dueSoonDays",
    "prep.p1.title",
    "prep.p1.leadDays",
    "trigger.startDate",
    "trigger.anchor",
    "trigger.seasons.0.unit",
    "trigger.autoComplete.1.to",
    "trigger.extendedUntil",
    "trigger.leadDays",
    "trigger.orEvery.every",
    "trigger.estimateFrom.target",
    "trigger.summaryMatch",
    "expectedCostMinor",
  ])("opens the section for %s", (key) => {
    expect(taskMoreInvalid({ [key]: "x" })).toBe(true);
  });

  it.each([
    "title",
    "assetId",
    "assigneeUserIds",
    "rotationOrder",
    "trigger",
    "trigger.every",
    "trigger.unit",
    "trigger.byWeekday",
    "trigger.entityId",
    "trigger.threshold",
  ])("leaves it closed for %s", (key) => {
    expect(taskMoreInvalid({ [key]: "x" })).toBe(false);
  });

  it("ignores an error that was cleared", () => {
    expect(taskMoreInvalid({ roomId: undefined, graceDays: "" })).toBe(false);
  });
});
