import { describe, expect, it } from "vitest";
import type { Dashboard } from "#lib/api/schemas/dashboard.ts";
import type { Task } from "#lib/api/schemas/tasks.ts";
import { rowFromDashboard, rowFromTask } from "./row";

const task = {
  id: "t1",
  title: "Service",
  assetId: "a1",
  assetName: "Familienauto",
  roomId: null,
  roomName: null,
  archivedAt: null,
  snoozedUntil: null,
  commentCount: 2,
  openNoteCount: 3,
  state: null,
} as unknown as Task;

describe("the open notes of a task's asset on its row", () => {
  it("come along from a listed task", () => {
    expect(rowFromTask(task, new Map()).openNoteCount).toBe(3);
  });

  it("come along from a dashboard entry", () => {
    const entry = {
      taskId: "t1",
      title: "Service",
      assetId: "a1",
      assetName: "Familienauto",
      roomId: null,
      roomName: null,
      assigneeUserId: null,
      assigneeName: null,
      status: "open",
      date: null,
      estimated: false,
      progress: null,
      openNoteCount: 1,
    } as unknown as Dashboard["upcoming"]["today"][number];
    expect(rowFromDashboard(entry).openNoteCount).toBe(1);
  });

  it("are 0 for a task without notes", () => {
    expect(
      rowFromTask({ ...task, openNoteCount: 0 }, new Map()).openNoteCount,
    ).toBe(0);
  });
});

describe("what a listed task still offers", () => {
  const withReasons = (...reasons: string[]) =>
    rowFromTask(
      { ...task, state: { reasons, currentAssigneeUserIds: [] } } as never,
      new Map(),
    );

  it("is nothing once its occurrence is done, and completing once it was skipped", () => {
    expect(withReasons("completed")).toMatchObject({
      done: true,
      settled: true,
    });
    expect(withReasons("skipped")).toMatchObject({
      done: false,
      settled: true,
    });
    expect(withReasons()).toMatchObject({ done: false, settled: false });
  });
});

describe("the vehicle whose odometer a task counts on", () => {
  const entry = (odometerAssetId: string | null) =>
    ({
      taskId: "t1",
      title: "Service",
      assetId: "a1",
      assetName: "Familienauto",
      roomId: null,
      roomName: null,
      assigneeUserId: null,
      assigneeName: null,
      status: "open",
      date: null,
      estimated: false,
      progress: null,
      openNoteCount: 0,
      odometerAssetId,
    }) as unknown as Dashboard["upcoming"]["today"][number];

  it("comes along from a dashboard entry", () => {
    expect(rowFromDashboard(entry("a1")).odometerAssetId).toBe("a1");
    expect(rowFromDashboard(entry(null)).odometerAssetId).toBeNull();
  });

  it("is read from the trigger of a listed task", () => {
    const counting = {
      v: 1,
      type: "counter_delta",
      entityId: "odometer:a1",
      threshold: 15000,
    };
    expect(
      rowFromTask({ ...task, trigger: counting } as unknown as Task, new Map())
        .odometerAssetId,
    ).toBe("a1");
    expect(
      rowFromTask(
        {
          ...task,
          trigger: { v: 1, type: "one_off", date: "2026-10-10" },
        } as unknown as Task,
        new Map(),
      ).odometerAssetId,
    ).toBeNull();
  });
});

const taskWith = (state: object | null): Task =>
  ({
    id: "t1",
    title: "Service",
    assetId: null,
    assetName: null,
    roomId: null,
    roomName: null,
    archivedAt: null,
    snoozedUntil: null,
    commentCount: 0,
    state: state && { reasons: [], ...state },
  }) as unknown as Task;

const guess = { date: "2026-11-03", confidence: "medium" };

describe("rowFromTask, the date and whether it is a guess", () => {
  it.each([
    ["no state", null, null, false],
    [
      "an exact date",
      { status: "ok", dueDate: "2026-12-01", dueKind: "exact", estimate: null },
      "2026-12-01",
      false,
    ],
    [
      "an estimate alone",
      { status: "ok", dueDate: null, dueKind: "estimated", estimate: guess },
      "2026-11-03",
      true,
    ],
    [
      "an estimate that comes before the hard limit",
      {
        status: "ok",
        dueDate: "2027-01-15",
        dueKind: "estimated",
        estimate: guess,
      },
      "2026-11-03",
      true,
    ],
    [
      "nothing yet",
      { status: "unknown", dueDate: null, dueKind: "none", estimate: null },
      null,
      false,
    ],
  ])("%s", (_name, state, date, estimated) => {
    const row = rowFromTask(taskWith(state), new Map());
    expect(row.date).toBe(date);
    expect(row.estimated).toBe(estimated);
  });
});
