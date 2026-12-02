import type { OdometerUnit, VehicleFuelType } from "#lib/api/enums.ts";
import type { Appointment } from "#lib/api/schemas/appointments.ts";
import type { Asset } from "#lib/api/schemas/assets.ts";
import type { FuelLog } from "#lib/api/schemas/fuel-logs.ts";
import type { InsurancePolicy } from "#lib/api/schemas/insurance.ts";
import type { Task } from "#lib/api/schemas/tasks.ts";
import type { TireSet } from "#lib/api/schemas/tire-sets.ts";
import type { VehicleStats } from "#lib/api/schemas/vehicle-stats.ts";
import { formatStart } from "#lib/appointments/format.ts";
import { sortTasks } from "#lib/assets/tasks.ts";
import { warrantyStatus } from "#lib/assets/warranty.ts";
import { diffDays } from "#lib/dates.ts";
import { formatDateShort, formatDay, formatNumber } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import { shownDate, shownDateIsEstimate } from "#lib/tasks/engine/shown.ts";
import { formatConsumption } from "#lib/vehicles/fuel-format.ts";
import { formatOdometer } from "#lib/vehicles/format.ts";
import { tireSeasonLabels } from "#lib/vehicles/labels.ts";
import { hasBattery } from "./parts";

/**
 * The one status line under each row of the part menu. These functions are pure: what they know of
 * the day comes in as `today`, and the text is worded in the language of the moment (the messages),
 * like the labels next to them in `lib/vehicles/`.
 */
export type StatusTone = "default" | "warning" | "danger";
export type PartStatus = { text: string; tone: StatusTone };

const SEPARATOR = " · ";

/** A cancellation deadline this close (days) is worth a warning: the reminder task prepares it 30 days ahead. */
export const CANCELLATION_WARNING_DAYS = 30;

const status = (parts: string[], tone: StatusTone = "default"): PartStatus => ({
  text: parts.join(SEPARATOR),
  tone,
});

/** A day as the lines show it: "12. Mär." within this year, with the year otherwise. */
function day(date: string, today: string): string {
  return formatDateShort(date, { today, weekday: false });
}

/** A task's date, marked as a guess when the engine only estimates it. */
function taskDay(
  state: NonNullable<Task["state"]>,
  today: string,
): string | null {
  const date = shownDate(state);
  if (date === null) return null;
  return shownDateIsEstimate(state)
    ? m.due_estimated_date({ date: day(date, today) })
    : m.garage_status_until({ date: day(date, today) });
}

const needsAction = (task: Pick<Task, "state">) =>
  task.state?.status === "due" || task.state?.status === "open";

/**
 * Overview: what the car needs next. A task that is overdue or due comes first (the most urgent one is
 * named, the others counted), then the next planned appointment (`appointments` soonest first, as the
 * API lists them), then the next task that has a date.
 */
export function overviewStatus(input: {
  tasks: readonly Task[];
  appointments: readonly Pick<
    Appointment,
    "allDay" | "startsAt" | "startDate"
  >[];
  today: string;
  timeZone: string;
}): PartStatus {
  const tasks = sortTasks([...input.tasks]);
  const overdue = tasks.filter((task) => task.state?.status === "overdue");
  const due = tasks.filter(needsAction);
  const urgent = [...overdue, ...due];
  const first = urgent[0];
  if (first) {
    const title = first.title;
    const text =
      first.state?.status === "overdue"
        ? m.garage_status_task_overdue({ title })
        : first.state?.status === "due"
          ? m.garage_status_task_due({ title })
          : m.garage_status_task_due_soon({ title });
    const more = urgent.length - 1;
    return status(
      more > 0 ? [text, m.garage_status_more({ count: more })] : [text],
      overdue.length > 0 ? "danger" : "warning",
    );
  }
  const appointment = input.appointments[0];
  if (appointment) {
    return status([
      m.garage_status_next_appointment({
        when: formatStart(appointment, {
          timeZone: input.timeZone,
          today: input.today,
        }),
      }),
    ]);
  }
  for (const task of tasks) {
    const date = task.state ? shownDate(task.state) : null;
    if (date !== null) {
      return status([
        m.garage_status_next_task({
          title: task.title,
          date: day(date, input.today),
        }),
      ]);
    }
  }
  return status([m.garage_status_nothing_due()]);
}

/**
 * Tires: the mounted set's season and tread depth, with the warning when the tread is below the limit of
 * the season. `sets` counts the sets that are not retired.
 */
export function tiresStatus(
  mounted: Pick<TireSet, "season" | "treadDepthMm" | "treadWarning"> | null,
  sets: number,
): PartStatus {
  if (mounted === null) {
    return status([
      sets > 0
        ? m.garage_status_tires_unmounted()
        : m.garage_status_tires_none(),
    ]);
  }
  const season = tireSeasonLabels[mounted.season]();
  if (mounted.treadDepthMm === null) {
    return status([m.garage_status_tires_mounted({ season })]);
  }
  const depth = formatNumber(mounted.treadDepthMm);
  return mounted.treadWarning
    ? status(
        [m.garage_status_tires_tread_warning({ season, depth })],
        "warning",
      )
    : status([m.garage_status_tires_tread({ season, depth })]);
}

/**
 * Engine and service: how far the service task is from falling due, in distance and date, and the open
 * notes to mention at the appointment. `task` is the vehicle's service task (`findExistingTask`), null
 * when it has none.
 */
export function serviceStatus(input: {
  task: Pick<Task, "state"> | null;
  openNotes: number;
  unit: OdometerUnit;
  today: string;
}): PartStatus {
  const notes =
    input.openNotes > 0
      ? [m.garage_status_notes({ count: input.openNotes })]
      : [];
  const state = input.task?.state ?? null;
  if (input.task === null) {
    return status([m.garage_status_service_none(), ...notes]);
  }
  if (state === null) {
    return status([m.garage_status_service_set_up(), ...notes]);
  }
  if (state.status === "overdue") {
    return status([m.due_overdue(), ...notes], "danger");
  }
  if (state.status === "due") {
    return status([m.due_due(), ...notes], "warning");
  }
  const parts: string[] = [];
  if (state.status === "open") parts.push(m.due_open());
  const remaining = state.progress
    ? Math.round(state.progress.target - state.progress.current)
    : 0;
  if (remaining > 0) {
    parts.push(
      m.garage_status_in_distance({
        distance: formatOdometer(remaining, input.unit),
      }),
    );
  }
  const date = taskDay(state, input.today);
  if (date !== null) parts.push(date);
  if (parts.length === 0) parts.push(m.garage_status_service_set_up());
  return status(
    [...parts, ...notes],
    state.status === "open" ? "warning" : "default",
  );
}

/**
 * Tank or battery: the average consumption and the day of the last fill (or charge). `logs` are the fills of
 * the log in any order, `consumption` the average per unit of the vehicle's statistics.
 */
export function energyStatus(input: {
  fuelType: VehicleFuelType | null;
  logs: readonly Pick<FuelLog, "date" | "unit">[];
  consumption: VehicleStats["consumption"];
  odometerUnit: OdometerUnit;
  today: string;
}): PartStatus {
  const last = input.logs.reduce<(typeof input.logs)[number] | null>(
    (newest, log) => (newest === null || log.date > newest.date ? log : newest),
    null,
  );
  const charging = last ? last.unit === "kWh" : hasBattery(input.fuelType);
  if (last === null) {
    return status([
      charging
        ? m.garage_status_energy_none_charge()
        : m.garage_status_energy_none_fuel(),
    ]);
  }
  const average =
    input.consumption.find(
      (entry) => entry.unit === last.unit && entry.averagePer100 !== null,
    ) ?? input.consumption.find((entry) => entry.averagePer100 !== null);
  const parts: string[] = [];
  if (average?.averagePer100 != null) {
    parts.push(
      m.garage_status_energy_average({
        value: formatConsumption(
          average.averagePer100,
          average.unit,
          input.odometerUnit,
        ),
      }),
    );
  }
  const date = day(last.date, input.today);
  parts.push(
    charging
      ? m.garage_status_energy_last_charge({ date })
      : m.garage_status_energy_last_fuel({ date }),
  );
  return status(parts);
}

/**
 * Body and papers: how many active policies cover the vehicle and the nearest cancellation deadline that
 * has not passed.
 */
export function papersStatus(input: {
  policies: readonly Pick<
    InsurancePolicy,
    "archivedAt" | "cancellationDeadline"
  >[];
  today: string;
}): PartStatus {
  const active = input.policies.filter((policy) => policy.archivedAt === null);
  if (active.length === 0) return status([m.garage_status_policies_none()]);
  const parts = [m.garage_status_policies({ count: active.length })];
  const deadline = active
    .map((policy) => policy.cancellationDeadline)
    .filter((date): date is string => date !== null && date >= input.today)
    .sort()[0];
  if (deadline === undefined) return status(parts);
  parts.push(m.garage_status_cancel_by({ date: day(deadline, input.today) }));
  return status(
    parts,
    diffDays(deadline, input.today) <= CANCELLATION_WARNING_DAYS
      ? "warning"
      : "default",
  );
}

/**
 * Accessories: how many belong to the car (the archived ones do not count) and, when one's warranty runs out
 * within `WARRANTY_EXPIRING_DAYS`, the nearest of those, with a warning. A plant has no warranty.
 */
export function accessoriesStatus(input: {
  accessories: readonly Pick<
    Asset,
    "name" | "kind" | "archivedAt" | "warrantyUntil" | "warrantyExtendedUntil"
  >[];
  today: string;
}): PartStatus {
  const active = input.accessories.filter((asset) => asset.archivedAt === null);
  if (active.length === 0) return status([m.garage_status_accessories()]);
  const parts = [m.garage_accessories_count({ count: active.length })];
  const expiring = active
    .filter((asset) => asset.kind !== "plant")
    .flatMap((asset) => {
      const warranty = warrantyStatus(asset, input.today);
      return warranty.status === "expiring" && warranty.until !== null
        ? [{ title: asset.name, until: warranty.until }]
        : [];
    })
    .sort((a, b) => a.until.localeCompare(b.until))[0];
  if (expiring === undefined) return status(parts);
  parts.push(
    m.garage_status_accessories_warranty({
      title: expiring.title,
      date: day(expiring.until, input.today),
    }),
  );
  return status(parts, "warning");
}

/** The next task of a vehicle (a row of the statistics' `nextTasks`) as the car's card in the list words it. */
export function nextTaskWhen(
  task: Pick<
    VehicleStats["nextTasks"][number],
    "status" | "date" | "estimated"
  >,
): PartStatus {
  if (task.status === "overdue") {
    return { text: m.due_overdue(), tone: "danger" };
  }
  if (task.status === "due") return { text: m.due_due(), tone: "warning" };
  const date = task.date === null ? null : formatDay(task.date);
  const text =
    date === null
      ? m.due_unknown()
      : task.estimated
        ? m.due_estimated_date({ date })
        : date;
  return { text, tone: task.status === "open" ? "warning" : "default" };
}
