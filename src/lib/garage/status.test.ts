import { afterEach, describe, expect, it } from "vitest";
import type { Asset } from "#lib/api/schemas/assets.ts";
import type { Task, TaskState } from "#lib/api/schemas/tasks.ts";
import { formatStart } from "#lib/appointments/format.ts";
import { formatDateShort, formatDay } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  getLocale as baseGetLocale,
  overwriteGetLocale,
} from "#lib/paraglide/runtime.js";
import { formatConsumption } from "#lib/vehicles/fuel-format.ts";
import { formatOdometer } from "#lib/vehicles/format.ts";
import { tireSeasonLabels } from "#lib/vehicles/labels.ts";
import {
  accessoriesStatus,
  CANCELLATION_WARNING_DAYS,
  energyStatus,
  nextTaskWhen,
  overviewStatus,
  papersStatus,
  serviceStatus,
  tiresStatus,
  type PartStatus,
} from "./status";

const today = "2026-12-02";
const timeZone = "Europe/Zurich";

/** Runs `check` with the messages of `locale`, then goes back to the base locale. */
function inLocale(locale: "de" | "en", check: () => void) {
  overwriteGetLocale(() => locale);
  try {
    check();
  } finally {
    overwriteGetLocale(baseGetLocale);
  }
}

afterEach(() => overwriteGetLocale(baseGetLocale));

const day = (date: string) => formatDateShort(date, { today, weekday: false });
const join = (...parts: string[]) => parts.join(" · ");

function state(over: Partial<TaskState> = {}): TaskState {
  return {
    status: "ok",
    dueDate: null,
    dueKind: "none",
    occurrenceKey: "k",
    windowStart: null,
    progress: null,
    estimate: null,
    missedCount: 0,
    reasons: [],
    currentAssigneeUserId: null,
    evaluatedAt: "2026-12-02T08:00:00.000Z",
    ...over,
  };
}

function task(title: string, over: Partial<TaskState> | null): Task {
  return {
    id: title,
    title,
    descriptionMd: "",
    category: "maintenance",
    priority: "normal",
    effortMinutes: null,
    assetId: "car",
    assetName: "Test car",
    roomId: null,
    roomName: null,
    trigger: { v: 1, type: "one_off", date: "2027-01-01" },
    assignMode: "none",
    assigneeUserId: null,
    rotationOrder: [],
    rotationStrategy: "fair",
    notifyMode: "assignee",
    graceDays: 0,
    dueSoonDays: null,
    snoozedUntil: null,
    archivedAt: null,
    source: "manual",
    externalSource: null,
    externalRef: null,
    externalUrl: null,
    createdBy: null,
    commentCount: 0,
    openNoteCount: 0,
    nextAppointment: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    state: over === null ? null : state(over),
  };
}

const timed = {
  allDay: false,
  startsAt: "2026-12-04T08:00:00.000Z",
  startDate: null,
};
const allDay = { allDay: true, startsAt: null, startDate: "2026-12-10" };

type Case = [
  name: string,
  status: () => PartStatus,
  expected: () => PartStatus,
];

const overview: Case[] = [
  [
    "an overdue task comes first and the other urgent ones are counted",
    () =>
      overviewStatus({
        tasks: [
          task("MFK", { status: "due", dueDate: today }),
          task("Service", { status: "overdue", dueDate: "2026-11-20" }),
          task("Vignette", { status: "open", dueDate: "2026-12-20" }),
        ],
        appointments: [timed],
        today,
        timeZone,
      }),
    () => ({
      text: join(
        m.garage_status_task_overdue({ title: "Service" }),
        m.garage_status_more({ count: 2 }),
      ),
      tone: "danger",
    }),
  ],
  [
    "a task that is due is named, with a warning",
    () =>
      overviewStatus({
        tasks: [task("MFK", { status: "due", dueDate: today })],
        appointments: [],
        today,
        timeZone,
      }),
    () => ({
      text: m.garage_status_task_due({ title: "MFK" }),
      tone: "warning",
    }),
  ],
  [
    "a task that is due soon says so",
    () =>
      overviewStatus({
        tasks: [task("Vignette", { status: "open", dueDate: "2026-12-20" })],
        appointments: [],
        today,
        timeZone,
      }),
    () => ({
      text: m.garage_status_task_due_soon({ title: "Vignette" }),
      tone: "warning",
    }),
  ],
  [
    "an urgent task beats an appointment",
    () =>
      overviewStatus({
        tasks: [task("MFK", { status: "due", dueDate: today })],
        appointments: [timed],
        today,
        timeZone,
      }),
    () => ({
      text: m.garage_status_task_due({ title: "MFK" }),
      tone: "warning",
    }),
  ],
  [
    "the next appointment (the first of the list) is worded like a task's badge",
    () =>
      overviewStatus({
        tasks: [task("Service", { status: "ok", dueDate: "2027-03-01" })],
        appointments: [timed, allDay],
        today,
        timeZone,
      }),
    () => ({
      text: m.garage_status_next_appointment({
        when: formatStart(timed, { timeZone, today }),
      }),
      tone: "default",
    }),
  ],
  [
    "an all-day appointment names its day",
    () =>
      overviewStatus({ tasks: [], appointments: [allDay], today, timeZone }),
    () => ({
      text: m.garage_status_next_appointment({
        when: formatStart(allDay, { timeZone, today }),
      }),
      tone: "default",
    }),
  ],
  [
    "without urgent tasks or appointments the next dated task is shown",
    () =>
      overviewStatus({
        tasks: [
          task("Vignette", {
            status: "ok",
            dueDate: "2027-01-31",
            dueKind: "exact",
          }),
          task("Service", {
            status: "ok",
            dueDate: "2027-03-01",
            dueKind: "exact",
          }),
        ],
        appointments: [],
        today,
        timeZone,
      }),
    () => ({
      text: m.garage_status_next_task({
        title: "Vignette",
        date: day("2027-01-31"),
      }),
      tone: "default",
    }),
  ],
  [
    "tasks without a date, snoozed ones and tasks the engine has not judged say nothing is due",
    () =>
      overviewStatus({
        tasks: [
          task("A", { status: "unknown" }),
          task("B", { status: "snoozed" }),
          task("C", null),
        ],
        appointments: [],
        today,
        timeZone,
      }),
    () => ({ text: m.garage_status_nothing_due(), tone: "default" }),
  ],
  [
    "no tasks and no appointments says nothing is due",
    () => overviewStatus({ tasks: [], appointments: [], today, timeZone }),
    () => ({ text: m.garage_status_nothing_due(), tone: "default" }),
  ],
];

const mountedSet = (over: object = {}) => ({
  season: "winter" as const,
  treadDepthMm: 6.5,
  treadWarning: false,
  ...over,
});

const tires: Case[] = [
  [
    "no sets at all",
    () => tiresStatus(null, 0),
    () => ({ text: m.garage_status_tires_none(), tone: "default" }),
  ],
  [
    "sets that are not mounted",
    () => tiresStatus(null, 2),
    () => ({ text: m.garage_status_tires_unmounted(), tone: "default" }),
  ],
  [
    "the mounted set's season and tread",
    () => tiresStatus(mountedSet(), 2),
    () => ({
      text: m.garage_status_tires_tread({
        season: tireSeasonLabels.winter(),
        depth: "6.5",
      }),
      tone: "default",
    }),
  ],
  [
    "a mounted set that was never measured",
    () => tiresStatus(mountedSet({ season: "summer", treadDepthMm: null }), 2),
    () => ({
      text: m.garage_status_tires_mounted({
        season: tireSeasonLabels.summer(),
      }),
      tone: "default",
    }),
  ],
  [
    "a tread below the limit is a warning",
    () =>
      tiresStatus(
        mountedSet({
          season: "all_season",
          treadDepthMm: 3,
          treadWarning: true,
        }),
        1,
      ),
    () => ({
      text: m.garage_status_tires_tread_warning({
        season: tireSeasonLabels.all_season(),
        depth: "3",
      }),
      tone: "warning",
    }),
  ],
];

const service: Case[] = [
  [
    "no service task",
    () => serviceStatus({ task: null, openNotes: 0, unit: "km", today }),
    () => ({ text: m.garage_status_service_none(), tone: "default" }),
  ],
  [
    "no service task, but open notes",
    () => serviceStatus({ task: null, openNotes: 2, unit: "km", today }),
    () => ({
      text: join(
        m.garage_status_service_none(),
        m.garage_status_notes({ count: 2 }),
      ),
      tone: "default",
    }),
  ],
  [
    "a task the engine has not judged yet",
    () =>
      serviceStatus({ task: task("S", null), openNotes: 1, unit: "km", today }),
    () => ({
      text: join(
        m.garage_status_service_set_up(),
        m.garage_status_notes({ count: 1 }),
      ),
      tone: "default",
    }),
  ],
  [
    "overdue",
    () =>
      serviceStatus({
        task: task("S", { status: "overdue", dueDate: "2026-11-01" }),
        openNotes: 0,
        unit: "km",
        today,
      }),
    () => ({ text: m.due_overdue(), tone: "danger" }),
  ],
  [
    "due, with the notes to mention",
    () =>
      serviceStatus({
        task: task("S", {
          status: "due",
          dueDate: today,
          progress: { current: 15200, target: 15000 },
        }),
        openNotes: 3,
        unit: "km",
        today,
      }),
    () => ({
      text: join(m.due_due(), m.garage_status_notes({ count: 3 })),
      tone: "warning",
    }),
  ],
  [
    "the remaining distance and the date of the time limit",
    () =>
      serviceStatus({
        task: task("S", {
          status: "ok",
          dueDate: "2027-03-12",
          dueKind: "exact",
          progress: { current: 10800, target: 15000, unit: "km" },
        }),
        openNotes: 0,
        unit: "km",
        today,
      }),
    () => ({
      text: join(
        m.garage_status_in_distance({ distance: formatOdometer(4200, "km") }),
        m.garage_status_until({ date: day("2027-03-12") }),
      ),
      tone: "default",
    }),
  ],
  [
    "the distance and an estimated date marked as a guess",
    () =>
      serviceStatus({
        task: task("S", {
          status: "ok",
          dueDate: "2027-12-01",
          dueKind: "estimated",
          estimate: { date: "2027-02-10", confidence: "low" },
          progress: { current: 9000, target: 15000 },
        }),
        openNotes: 1,
        unit: "km",
        today,
      }),
    () => ({
      text: join(
        m.garage_status_in_distance({ distance: formatOdometer(6000, "km") }),
        m.due_estimated_date({ date: day("2027-02-10") }),
        m.garage_status_notes({ count: 1 }),
      ),
      tone: "default",
    }),
  ],
  [
    "miles in the unit of the vehicle",
    () =>
      serviceStatus({
        task: task("S", {
          status: "ok",
          progress: { current: 5000, target: 10000 },
        }),
        openNotes: 0,
        unit: "mi",
        today,
      }),
    () => ({
      text: m.garage_status_in_distance({
        distance: formatOdometer(5000, "mi"),
      }),
      tone: "default",
    }),
  ],
  [
    "a service that is due soon says so, with what is left",
    () =>
      serviceStatus({
        task: task("S", {
          status: "open",
          dueDate: "2026-12-20",
          dueKind: "exact",
          progress: { current: 14800, target: 15000 },
        }),
        openNotes: 0,
        unit: "km",
        today,
      }),
    () => ({
      text: join(
        m.due_open(),
        m.garage_status_in_distance({ distance: formatOdometer(200, "km") }),
        m.garage_status_until({ date: day("2026-12-20") }),
      ),
      tone: "warning",
    }),
  ],
  [
    "a date only (a service set up by hand)",
    () =>
      serviceStatus({
        task: task("S", {
          status: "ok",
          dueDate: "2027-06-30",
          dueKind: "exact",
        }),
        openNotes: 0,
        unit: "km",
        today,
      }),
    () => ({
      text: m.garage_status_until({ date: day("2027-06-30") }),
      tone: "default",
    }),
  ],
  [
    "nothing to say about the due date",
    () =>
      serviceStatus({
        task: task("S", { status: "ok" }),
        openNotes: 0,
        unit: "km",
        today,
      }),
    () => ({ text: m.garage_status_service_set_up(), tone: "default" }),
  ],
];

const fill = (date: string, unit: "l" | "kWh" = "l") => ({ date, unit });
const average = (unit: "l" | "kWh", averagePer100: number | null) => ({
  unit,
  averagePer100,
  stretchCount: 3,
  last: [],
});

const energy: Case[] = [
  [
    "nothing filled up yet",
    () =>
      energyStatus({
        fuelType: "petrol",
        logs: [],
        consumption: [],
        odometerUnit: "km",
        today,
      }),
    () => ({ text: m.garage_status_energy_none_fuel(), tone: "default" }),
  ],
  [
    "nothing charged yet, for an electric vehicle",
    () =>
      energyStatus({
        fuelType: "electric",
        logs: [],
        consumption: [],
        odometerUnit: "km",
        today,
      }),
    () => ({ text: m.garage_status_energy_none_charge(), tone: "default" }),
  ],
  [
    "the day of the newest fill, whatever the order of the log",
    () =>
      energyStatus({
        fuelType: "diesel",
        logs: [fill("2026-10-01"), fill("2026-11-15"), fill("2026-11-01")],
        consumption: [],
        odometerUnit: "km",
        today,
      }),
    () => ({
      text: m.garage_status_energy_last_fuel({ date: day("2026-11-15") }),
      tone: "default",
    }),
  ],
  [
    "the average consumption and the last fill",
    () =>
      energyStatus({
        fuelType: "petrol",
        logs: [fill("2026-11-15")],
        consumption: [average("l", 7.44)],
        odometerUnit: "km",
        today,
      }),
    () => ({
      text: join(
        m.garage_status_energy_average({
          value: formatConsumption(7.44, "l", "km"),
        }),
        m.garage_status_energy_last_fuel({ date: day("2026-11-15") }),
      ),
      tone: "default",
    }),
  ],
  [
    "a charge is worded as one and takes the average of kWh",
    () =>
      energyStatus({
        fuelType: "plugin_hybrid",
        logs: [fill("2026-11-02", "l"), fill("2026-11-20", "kWh")],
        consumption: [average("l", 5.1), average("kWh", 16.5)],
        odometerUnit: "km",
        today,
      }),
    () => ({
      text: join(
        m.garage_status_energy_average({
          value: formatConsumption(16.5, "kWh", "km"),
        }),
        m.garage_status_energy_last_charge({ date: day("2026-11-20") }),
      ),
      tone: "default",
    }),
  ],
  [
    "an average that is not worked out yet is left out",
    () =>
      energyStatus({
        fuelType: "petrol",
        logs: [fill("2026-11-15")],
        consumption: [average("l", null)],
        odometerUnit: "km",
        today,
      }),
    () => ({
      text: m.garage_status_energy_last_fuel({ date: day("2026-11-15") }),
      tone: "default",
    }),
  ],
  [
    "miles show the distance in the vehicle's unit",
    () =>
      energyStatus({
        fuelType: "petrol",
        logs: [fill("2026-11-15")],
        consumption: [average("l", 9)],
        odometerUnit: "mi",
        today,
      }),
    () => ({
      text: join(
        m.garage_status_energy_average({
          value: formatConsumption(9, "l", "mi"),
        }),
        m.garage_status_energy_last_fuel({ date: day("2026-11-15") }),
      ),
      tone: "default",
    }),
  ],
];

const policy = (
  cancellationDeadline: string | null,
  archivedAt: string | null = null,
) => ({ cancellationDeadline, archivedAt });

const papers: Case[] = [
  [
    "no policy",
    () => papersStatus({ policies: [], today }),
    () => ({ text: m.garage_status_policies_none(), tone: "default" }),
  ],
  [
    "policies without a deadline",
    () => papersStatus({ policies: [policy(null), policy(null)], today }),
    () => ({ text: m.garage_status_policies({ count: 2 }), tone: "default" }),
  ],
  [
    "the nearest deadline of several",
    () =>
      papersStatus({
        policies: [policy("2027-09-30"), policy("2027-03-31"), policy(null)],
        today,
      }),
    () => ({
      text: join(
        m.garage_status_policies({ count: 3 }),
        m.garage_status_cancel_by({ date: day("2027-03-31") }),
      ),
      tone: "default",
    }),
  ],
  [
    "a deadline that has passed is not the nearest",
    () =>
      papersStatus({
        policies: [policy("2026-11-30"), policy("2027-05-31")],
        today,
      }),
    () => ({
      text: join(
        m.garage_status_policies({ count: 2 }),
        m.garage_status_cancel_by({ date: day("2027-05-31") }),
      ),
      tone: "default",
    }),
  ],
  [
    "a deadline today is still ahead, and a warning",
    () => papersStatus({ policies: [policy(today)], today }),
    () => ({
      text: join(
        m.garage_status_policies({ count: 1 }),
        m.garage_status_cancel_by({ date: day(today) }),
      ),
      tone: "warning",
    }),
  ],
  [
    "a deadline 30 days away is a warning",
    () => papersStatus({ policies: [policy("2027-01-01")], today }),
    () => ({
      text: join(
        m.garage_status_policies({ count: 1 }),
        m.garage_status_cancel_by({ date: day("2027-01-01") }),
      ),
      tone: "warning",
    }),
  ],
  [
    "a deadline 31 days away is not",
    () => papersStatus({ policies: [policy("2027-01-02")], today }),
    () => ({
      text: join(
        m.garage_status_policies({ count: 1 }),
        m.garage_status_cancel_by({ date: day("2027-01-02") }),
      ),
      tone: "default",
    }),
  ],
  [
    "an archived policy counts for nothing",
    () =>
      papersStatus({
        policies: [
          policy("2026-12-10", "2026-01-01T00:00:00.000Z"),
          policy(null),
        ],
        today,
      }),
    () => ({ text: m.garage_status_policies({ count: 1 }), tone: "default" }),
  ],
];

const accessory = (
  name: string,
  over: Partial<
    Pick<
      Asset,
      "kind" | "archivedAt" | "warrantyUntil" | "warrantyExtendedUntil"
    >
  > = {},
) => ({
  name,
  kind: "device" as const,
  archivedAt: null,
  warrantyUntil: null,
  warrantyExtendedUntil: null,
  ...over,
});

const accessories: Case[] = [
  [
    "no accessory",
    () => accessoriesStatus({ accessories: [], today }),
    () => ({ text: m.garage_status_accessories(), tone: "default" }),
  ],
  [
    "one accessory without a warranty",
    () => accessoriesStatus({ accessories: [accessory("Roof box")], today }),
    () => ({ text: m.garage_accessories_count({ count: 1 }), tone: "default" }),
  ],
  [
    "several accessories are counted",
    () =>
      accessoriesStatus({
        accessories: [accessory("Roof box"), accessory("Child seat")],
        today,
      }),
    () => ({ text: m.garage_accessories_count({ count: 2 }), tone: "default" }),
  ],
  [
    "an archived accessory counts for nothing",
    () =>
      accessoriesStatus({
        accessories: [
          accessory("Roof box"),
          accessory("Old carrier", { archivedAt: "2026-01-01T00:00:00.000Z" }),
        ],
        today,
      }),
    () => ({ text: m.garage_accessories_count({ count: 1 }), tone: "default" }),
  ],
  [
    "only archived accessories are none",
    () =>
      accessoriesStatus({
        accessories: [
          accessory("Old carrier", { archivedAt: "2026-01-01T00:00:00.000Z" }),
        ],
        today,
      }),
    () => ({ text: m.garage_status_accessories(), tone: "default" }),
  ],
  [
    "a warranty that runs out soon is named, with a warning",
    () =>
      accessoriesStatus({
        accessories: [accessory("Roof box", { warrantyUntil: "2027-01-15" })],
        today,
      }),
    () => ({
      text: join(
        m.garage_accessories_count({ count: 1 }),
        m.garage_status_accessories_warranty({
          title: "Roof box",
          date: day("2027-01-15"),
        }),
      ),
      tone: "warning",
    }),
  ],
  [
    "the nearest of several warranties that run out soon",
    () =>
      accessoriesStatus({
        accessories: [
          accessory("Carrier", { warrantyUntil: "2027-02-20" }),
          accessory("Roof box", { warrantyUntil: "2027-01-15" }),
          accessory("Child seat", { warrantyUntil: "2027-12-31" }),
        ],
        today,
      }),
    () => ({
      text: join(
        m.garage_accessories_count({ count: 3 }),
        m.garage_status_accessories_warranty({
          title: "Roof box",
          date: day("2027-01-15"),
        }),
      ),
      tone: "warning",
    }),
  ],
  [
    "the extended warranty counts when it is the later one",
    () =>
      accessoriesStatus({
        accessories: [
          accessory("Roof box", {
            warrantyUntil: "2026-12-20",
            warrantyExtendedUntil: "2027-02-01",
          }),
        ],
        today,
      }),
    () => ({
      text: join(
        m.garage_accessories_count({ count: 1 }),
        m.garage_status_accessories_warranty({
          title: "Roof box",
          date: day("2027-02-01"),
        }),
      ),
      tone: "warning",
    }),
  ],
  [
    "a warranty that ends today is still one that runs out",
    () =>
      accessoriesStatus({
        accessories: [accessory("Roof box", { warrantyUntil: today })],
        today,
      }),
    () => ({
      text: join(
        m.garage_accessories_count({ count: 1 }),
        m.garage_status_accessories_warranty({
          title: "Roof box",
          date: day(today),
        }),
      ),
      tone: "warning",
    }),
  ],
  [
    "a warranty 90 days away is the last one that runs out soon",
    () =>
      accessoriesStatus({
        accessories: [accessory("Roof box", { warrantyUntil: "2027-03-02" })],
        today,
      }),
    () => ({
      text: join(
        m.garage_accessories_count({ count: 1 }),
        m.garage_status_accessories_warranty({
          title: "Roof box",
          date: day("2027-03-02"),
        }),
      ),
      tone: "warning",
    }),
  ],
  [
    "a warranty 91 days away is not mentioned",
    () =>
      accessoriesStatus({
        accessories: [accessory("Roof box", { warrantyUntil: "2027-03-03" })],
        today,
      }),
    () => ({ text: m.garage_accessories_count({ count: 1 }), tone: "default" }),
  ],
  [
    "a warranty that has run out is not mentioned",
    () =>
      accessoriesStatus({
        accessories: [accessory("Roof box", { warrantyUntil: "2026-12-01" })],
        today,
      }),
    () => ({ text: m.garage_accessories_count({ count: 1 }), tone: "default" }),
  ],
  [
    "the warranty of an archived accessory is not mentioned",
    () =>
      accessoriesStatus({
        accessories: [
          accessory("Roof box"),
          accessory("Old carrier", {
            warrantyUntil: "2027-01-15",
            archivedAt: "2026-01-01T00:00:00.000Z",
          }),
        ],
        today,
      }),
    () => ({ text: m.garage_accessories_count({ count: 1 }), tone: "default" }),
  ],
  [
    "a plant has no warranty to mention",
    () =>
      accessoriesStatus({
        accessories: [
          accessory("Ivy", { kind: "plant", warrantyUntil: "2027-01-15" }),
        ],
        today,
      }),
    () => ({ text: m.garage_accessories_count({ count: 1 }), tone: "default" }),
  ],
];

const groups: [string, Case[]][] = [
  ["overview", overview],
  ["tires", tires],
  ["service", service],
  ["energy", energy],
  ["papers", papers],
  ["accessories", accessories],
];

describe.each(groups)("the %s line", (_name, cases) => {
  for (const locale of ["de", "en"] as const) {
    it.each(cases)(`${locale}: %s`, (_case, actual, expected) => {
      inLocale(locale, () => {
        expect(actual()).toEqual(expected());
      });
    });
  }
});

describe("the wording", () => {
  it("is German in the base locale and English in the other", () => {
    inLocale("de", () => {
      expect(
        serviceStatus({ task: null, openNotes: 2, unit: "km", today }).text,
      ).toBe("Noch kein Service eingerichtet · 2 offene Anliegen");
      expect(tiresStatus(null, 0).text).toBe("Noch keine Reifensätze");
    });
    inLocale("en", () => {
      expect(
        serviceStatus({ task: null, openNotes: 2, unit: "km", today }).text,
      ).toBe("No service set up yet · 2 open notes");
      expect(tiresStatus(null, 0).text).toBe("No tire sets yet");
    });
  });

  it("counts the accessories in the plural of each language", () => {
    const input = {
      accessories: [accessory("Roof box"), accessory("Child seat")],
      today,
    };
    inLocale("de", () => {
      expect(accessoriesStatus(input).text).toBe("2 Zubehörteile");
      expect(accessoriesStatus({ accessories: [], today }).text).toBe(
        "Noch kein Zubehör",
      );
      expect(
        accessoriesStatus({ accessories: [accessory("Dachbox")], today }).text,
      ).toBe("1 Zubehörteil");
    });
    inLocale("en", () => {
      expect(accessoriesStatus(input).text).toBe("2 accessories");
      expect(accessoriesStatus({ accessories: [], today }).text).toBe(
        "No accessories yet",
      );
      expect(
        accessoriesStatus({ accessories: [accessory("Roof box")], today }).text,
      ).toBe("1 accessory");
    });
  });

  it("puts the distance first, then the date, with the number formatting of the language", () => {
    const input = {
      task: task("S", {
        status: "ok" as const,
        dueDate: "2027-03-12",
        dueKind: "exact" as const,
        progress: { current: 10800, target: 15000 },
      }),
      openNotes: 0,
      unit: "km" as const,
      today,
    };
    inLocale("en", () => {
      expect(serviceStatus(input).text).toMatch(/^In 4,200 km · by .+2027$/);
    });
    inLocale("de", () => {
      expect(serviceStatus(input).text).toMatch(/^In 4\D200 km · bis .+2027$/);
    });
  });

  it("warns 30 days ahead of a cancellation deadline", () => {
    expect(CANCELLATION_WARNING_DAYS).toBe(30);
  });
});

describe("the next task of a car in the list", () => {
  const when = (
    status: "overdue" | "due" | "open" | "ok",
    date: string | null,
    estimated = false,
  ) => nextTaskWhen({ status, date, estimated });

  it.each([
    [
      "overdue",
      () => when("overdue", "2026-11-01"),
      () => m.due_overdue(),
      "danger",
    ],
    ["due", () => when("due", "2026-12-02"), () => m.due_due(), "warning"],
    [
      "a date",
      () => when("ok", "2027-03-12"),
      () => formatDay("2027-03-12"),
      "default",
    ],
    [
      "an estimated date",
      () => when("ok", "2027-03-12", true),
      () => m.due_estimated_date({ date: formatDay("2027-03-12") }),
      "default",
    ],
    ["no date", () => when("ok", null), () => m.due_unknown(), "default"],
    [
      "open",
      () => when("open", "2027-01-05"),
      () => formatDay("2027-01-05"),
      "warning",
    ],
  ] as const)("says %s", (_name, actual, text, tone) => {
    for (const locale of ["de", "en"] as const) {
      inLocale(locale, () => {
        expect(actual()).toEqual({ text: text(), tone });
      });
    }
  });
});
