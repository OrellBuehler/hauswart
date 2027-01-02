import { describe, expect, it } from "vitest";
import type { Dashboard } from "#lib/api/schemas/dashboard.ts";
import type { Task } from "#lib/api/schemas/tasks.ts";
import {
  assigneeIdsOf,
  assigneesFromIds,
  assigneesOfDashboardTask,
  currentAssigneeIdsOf,
} from "./assignees";
import { rowFromDashboard, rowFromTask } from "./row";

const people = new Map([
  ["u1", "Anna"],
  ["u2", "Ben"],
]);

describe("assigneeIdsOf", () => {
  it.each([
    [
      "the list",
      { assigneeUserId: "u1", assigneeUserIds: ["u1", "u2"] },
      ["u1", "u2"],
    ],
    [
      "the list in its own order",
      { assigneeUserId: "u2", assigneeUserIds: ["u2", "u1"] },
      ["u2", "u1"],
    ],
    [
      "an empty list over the single field",
      { assigneeUserId: "u1", assigneeUserIds: [] },
      [],
    ],
    ["the single field of an older server", { assigneeUserId: "u1" }, ["u1"]],
    ["nobody", { assigneeUserId: null }, []],
    [
      "nobody with an empty list",
      { assigneeUserId: null, assigneeUserIds: [] },
      [],
    ],
  ])("reads %s", (_, task, expected) => {
    expect(assigneeIdsOf(task)).toEqual(expected);
  });

  it("returns a copy", () => {
    const ids = ["u1"];
    const read = assigneeIdsOf({ assigneeUserId: "u1", assigneeUserIds: ids });
    read.push("u2");
    expect(ids).toEqual(["u1"]);
  });
});

describe("currentAssigneeIdsOf", () => {
  it.each([
    [
      "the list",
      { currentAssigneeUserId: "u1", currentAssigneeUserIds: ["u1", "u2"] },
      ["u1", "u2"],
    ],
    [
      "the single field of an older server",
      { currentAssigneeUserId: "u2" },
      ["u2"],
    ],
    ["nobody", { currentAssigneeUserId: null }, []],
    ["no state", null, []],
    ["a state not read yet", undefined, []],
  ])("reads %s", (_, state, expected) => {
    expect(currentAssigneeIdsOf(state)).toEqual(expected);
  });
});

describe("assigneesFromIds", () => {
  it("pairs ids with names and leaves a stranger without one", () => {
    expect(assigneesFromIds(["u2", "x"], people)).toEqual([
      { id: "u2", name: "Ben" },
      { id: "x", name: null },
    ]);
  });
});

describe("assigneesOfDashboardTask", () => {
  it.each([
    [
      "every name of a shared task",
      {
        assigneeUserId: "u1",
        assigneeName: "Anna",
        assigneeUserIds: ["u1", "u2"],
        assigneeNames: ["Anna", "Ben"],
      },
      [
        { id: "u1", name: "Anna" },
        { id: "u2", name: "Ben" },
      ],
    ],
    [
      "the single person of an older server",
      { assigneeUserId: "u1", assigneeName: "Anna" },
      [{ id: "u1", name: "Anna" }],
    ],
    [
      "names that cannot be paired with the ids (one person is unknown)",
      {
        assigneeUserId: "u1",
        assigneeName: "Anna",
        assigneeUserIds: ["u1", "gone"],
        assigneeNames: ["Anna"],
      },
      [
        { id: "u1", name: "Anna" },
        { id: "gone", name: null },
      ],
    ],
    ["nobody", { assigneeUserId: null, assigneeName: null }, []],
  ])("reads %s", (_, task, expected) => {
    expect(assigneesOfDashboardTask(task)).toEqual(expected);
  });
});

describe("a task row shows everyone the task belongs to", () => {
  const task = {
    id: "t1",
    title: "Wash the windows",
    assetId: null,
    assetName: null,
    roomId: null,
    roomName: null,
    archivedAt: null,
    snoozedUntil: null,
    state: {
      status: "open",
      reasons: [],
      currentAssigneeUserId: "u1",
      currentAssigneeUserIds: ["u1", "u2"],
    },
  } as unknown as Task;

  it("from a listed task", () => {
    expect(rowFromTask(task, people).assignees).toEqual([
      { id: "u1", name: "Anna" },
      { id: "u2", name: "Ben" },
    ]);
  });

  it("from a listed task of an older server", () => {
    const old = {
      ...task,
      state: { status: "open", reasons: [], currentAssigneeUserId: "u2" },
    } as unknown as Task;
    expect(rowFromTask(old, people).assignees).toEqual([
      { id: "u2", name: "Ben" },
    ]);
  });

  it("from a dashboard entry", () => {
    const entry = {
      taskId: "t1",
      title: "Wash the windows",
      assetId: null,
      assetName: null,
      roomId: null,
      roomName: null,
      assigneeUserId: "u1",
      assigneeName: "Anna",
      assigneeUserIds: ["u1", "u2"],
      assigneeNames: ["Anna", "Ben"],
      status: "open",
      date: null,
      estimated: false,
      progress: null,
    } as unknown as Dashboard["upcoming"]["today"][number];
    expect(rowFromDashboard(entry).assignees.map((a) => a.name)).toEqual([
      "Anna",
      "Ben",
    ]);
  });

  it("is empty for a task nobody is responsible for", () => {
    expect(
      rowFromTask({ ...task, state: null } as unknown as Task, people)
        .assignees,
    ).toEqual([]);
  });
});
