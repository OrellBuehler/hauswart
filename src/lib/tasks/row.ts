import type { Dashboard } from "#lib/api/schemas/dashboard.ts";
import type { NextAppointment, Task } from "#lib/api/schemas/tasks.ts";
import { daysUntil, formatDateShort, formatRelativeDays } from "#lib/format.ts";
import { odometerAssetOfTrigger } from "#lib/vehicles/odometer.ts";
import {
  assigneesFromIds,
  assigneesOfDashboardTask,
  currentAssigneeIdsOf,
  type Assignee,
} from "./assignees";
import { shownDate, shownDateIsEstimate } from "./engine/shown";
import type { DueStatus, Trigger } from "./engine/types";
import { isDone, isSettled } from "./settled";

/** What a task row needs to render; built from a dashboard entry or a listed task. */
type DashboardTask = Dashboard["upcoming"]["today"][number];

export type TaskRowData = {
  id: string;
  title: string;
  assetId: string | null;
  assetName: string | null;
  roomId: string | null;
  roomName: string | null;
  /** Everyone the task is the responsibility of now (one person, several who share it, or nobody). */
  assignees: Assignee[];
  status: DueStatus;
  date: string | null;
  estimated: boolean;
  progress: {
    current: number;
    target: number;
    unit?: string | undefined;
  } | null;
  archived: boolean;
  /** The occurrence shown is done (`isDone`): no check. */
  done: boolean;
  /** Done or skipped (`isSettled`): nothing to skip or put off. */
  settled: boolean;
  snoozedUntil: string | null;
  commentCount?: number;
  /** Open notes on the task's asset, to mention at this appointment. */
  openNoteCount?: number;
  /** The vehicle whose odometer the task counts on, else null: completing it asks for the reading first. */
  odometerAssetId?: string | null;
  /** The earliest planned appointment of the task. */
  nextAppointment?: NextAppointment | null;
  trigger?: Trigger;
};

export function rowFromDashboard(task: DashboardTask): TaskRowData {
  return {
    id: task.taskId,
    title: task.title,
    assetId: task.assetId,
    assetName: task.assetName,
    roomId: task.roomId,
    roomName: task.roomName,
    assignees: assigneesOfDashboardTask(task),
    status: task.status,
    date: task.date,
    estimated: task.estimated,
    progress: task.progress,
    archived: false,
    done: false,
    settled: false,
    snoozedUntil: null,
    openNoteCount: task.openNoteCount,
    odometerAssetId: task.odometerAssetId,
    nextAppointment: task.nextAppointment,
  };
}

export type AssetPlace = { roomId: string | null; roomName: string | null };

/** A listed task; a task without its own room shows the room of its asset. */
export function rowFromTask(
  task: Task,
  people: ReadonlyMap<string, string>,
  assets: ReadonlyMap<string, AssetPlace> = new Map(),
): TaskRowData {
  const assetPlace = task.assetId ? assets.get(task.assetId) : undefined;
  const state = task.state;
  return {
    id: task.id,
    title: task.title,
    assetId: task.assetId,
    assetName: task.assetName,
    roomId: task.roomId ?? assetPlace?.roomId ?? null,
    roomName: task.roomName ?? assetPlace?.roomName ?? null,
    assignees: assigneesFromIds(currentAssigneeIdsOf(state), people),
    status: state?.status ?? "unknown",
    date: state ? shownDate(state) : null,
    estimated: state !== null && shownDateIsEstimate(state),
    progress: state?.progress ?? null,
    archived: task.archivedAt !== null,
    done: isDone(state),
    settled: isSettled(state),
    snoozedUntil: task.snoozedUntil,
    commentCount: task.commentCount,
    openNoteCount: task.openNoteCount,
    odometerAssetId: odometerAssetOfTrigger(task.trigger),
    nextAppointment: task.nextAppointment,
    trigger: task.trigger,
  };
}

/** Relative and absolute wording for a due date, e.g. "in 3 days" and "Sat, 10 Oct". */
export function dueWording(
  date: string,
  today: string,
): { relative: string; absolute: string; days: number } {
  const days = daysUntil(date, today);
  return {
    days,
    relative: formatRelativeDays(days),
    absolute: formatDateShort(date, { today }),
  };
}
