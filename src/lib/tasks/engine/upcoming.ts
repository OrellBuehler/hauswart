import type { DuePeriod } from "#lib/api/enums.ts";
import { addDays, isoWeekEnd } from "#lib/dates.ts";
import type { PrepState } from "./preparations";
import { shownDate, shownDateIsEstimate } from "./shown";
import type { DueResult } from "./types";

export type UpcomingPrep = {
  id: string;
  label?: string;
  state: PrepState;
};

export type UpcomingInput = {
  taskId: string;
  title: string;
  due: DueResult;
  preps?: UpcomingPrep[];
};

export type UpcomingItem = {
  taskId: string;
  title: string;
  due: DueResult;
  date: string | null;
  estimated: boolean;
};

export type UpcomingPrepItem = {
  taskId: string;
  title: string;
  prepId: string;
  label?: string;
  state: PrepState;
  date: string | null;
};

export type Upcoming = {
  overdue: UpcomingItem[];
  today: UpcomingItem[];
  thisWeek: UpcomingItem[];
  later: UpcomingItem[];
  signalBased: UpcomingItem[];
  preparations: UpcomingPrepItem[];
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byDate(a: UpcomingItem, b: UpcomingItem): number {
  return (
    compareText(a.date ?? "", b.date ?? "") ||
    Number(a.estimated) - Number(b.estimated) ||
    compareText(a.title, b.title) ||
    compareText(a.taskId, b.taskId)
  );
}

/**
 * Which day a task belongs to, by the date it is shown with: the bucket of the dashboard and the `due` filter of the
 * list. Null for a snoozed task and one without a date.
 */
export function duePeriodOf(
  due: Parameters<typeof shownDate>[0] & Pick<DueResult, "status">,
  today: string,
): DuePeriod | "later" | null {
  const date = shownDate(due);
  if (due.status === "snoozed" || date === null) return null;
  // A guess that has passed is not late: it is a reason to look today.
  if (date < today && !shownDateIsEstimate(due)) return "overdue";
  if (date <= today) return "today";
  return date <= isoWeekEnd(today) ? "thisWeek" : "later";
}

export function buildUpcoming(
  items: UpcomingInput[],
  today: string,
  horizonDays: number,
): Upcoming {
  const result: Upcoming = {
    overdue: [],
    today: [],
    thisWeek: [],
    later: [],
    signalBased: [],
    preparations: [],
  };
  const horizonEnd = addDays(today, horizonDays);

  for (const item of items) {
    const { due } = item;
    const date = shownDate(due);
    const estimated = shownDateIsEstimate(due);

    for (const prep of item.preps ?? []) {
      if (prep.state !== "now") continue;
      result.preparations.push({
        taskId: item.taskId,
        title: item.title,
        prepId: prep.id,
        ...(prep.label !== undefined ? { label: prep.label } : {}),
        state: prep.state,
        date,
      });
    }

    if (due.status === "snoozed") continue;
    const entry: UpcomingItem = {
      taskId: item.taskId,
      title: item.title,
      due,
      date,
      estimated,
    };
    if (date === null) {
      if (due.progress || due.status === "unknown") {
        result.signalBased.push(entry);
      }
    } else if (date <= horizonEnd) {
      const period = duePeriodOf(due, today);
      if (period) result[period].push(entry);
    }
  }

  result.overdue.sort(byDate);
  result.today.sort(byDate);
  result.thisWeek.sort(byDate);
  result.later.sort(byDate);
  result.signalBased.sort(
    (a, b) => compareText(a.title, b.title) || compareText(a.taskId, b.taskId),
  );
  result.preparations.sort(
    (a, b) =>
      compareText(a.date ?? "9999-99-99", b.date ?? "9999-99-99") ||
      compareText(a.title, b.title) ||
      compareText(a.prepId, b.prepId),
  );
  return result;
}
