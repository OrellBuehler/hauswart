import { describe, expect, it } from "vitest";
import { m } from "#lib/paraglide/messages.js";
import {
  appointmentMoreFilled,
  appointmentMoreInvalid,
  appointmentMoreSummary,
} from "./form-more";

const empty = {
  location: "",
  taskId: null,
  assetId: null,
  contactId: null,
  notes: "",
};

describe("appointmentMoreFilled", () => {
  it("counts nothing for a new appointment", () => {
    expect(appointmentMoreFilled(empty)).toBe(0);
    expect(
      appointmentMoreFilled({ ...empty, location: "  ", notes: " " }),
    ).toBe(0);
  });

  it("counts each field that holds something once", () => {
    expect(
      appointmentMoreFilled({
        location: "Werkstatt",
        taskId: "t1",
        assetId: "a1",
        contactId: "c1",
        notes: "Schlüssel mitbringen",
      }),
    ).toBe(5);
  });
});

describe("appointmentMoreSummary", () => {
  it("names the task the appointment is for", () => {
    expect(appointmentMoreSummary("t1", "Filter wechseln")).toBe(
      m.appointment_more_summary_task({ title: "Filter wechseln" }),
    );
  });

  it("is empty without a task or before its title is known", () => {
    expect(appointmentMoreSummary(null, "Filter wechseln")).toBe("");
    expect(appointmentMoreSummary("t1", null)).toBe("");
    expect(appointmentMoreSummary("t1", undefined)).toBe("");
  });
});

describe("appointmentMoreInvalid", () => {
  it.each([
    "location",
    "notes",
    "taskId",
    "assetId",
    "contactId",
    "occurrenceKey",
  ])("opens the section for %s", (key) => {
    expect(appointmentMoreInvalid({ [key]: "x" })).toBe(true);
  });

  it.each(["title", "startDate", "startTime", "endDate", "endTime"])(
    "leaves it closed for %s",
    (key) => {
      expect(appointmentMoreInvalid({ [key]: "x" })).toBe(false);
    },
  );

  it("ignores a cleared error", () => {
    expect(appointmentMoreInvalid({ location: undefined })).toBe(false);
  });
});
