import { describe, expect, it } from "vitest";
import { formatDay } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  defaultDeadlineMode,
  defectMoreFilled,
  defectMoreInvalid,
  defectMoreSummary,
  type DefectMoreInput,
} from "./form-more";

function fresh(over: Partial<DefectMoreInput> = {}): DefectMoreInput {
  return {
    locationDetail: "",
    discoveredOn: "2026-11-21",
    today: "2026-11-21",
    contactId: "",
    mode: "auto",
    deadlineDate: "",
    handoverDate: "2026-03-01",
    deadlineMonths: 24,
    ...over,
  };
}

describe("defectMoreFilled", () => {
  it("counts nothing for a new defect with a handover date", () => {
    expect(defectMoreFilled(fresh())).toBe(0);
  });

  it("counts nothing for a new defect without one, whose deadline is none", () => {
    expect(defectMoreFilled(fresh({ handoverDate: null, mode: "none" }))).toBe(
      0,
    );
  });

  it("counts the deadline once it differs from what a new defect starts with", () => {
    expect(defectMoreFilled(fresh({ mode: "none" }))).toBe(1);
    expect(defectMoreFilled(fresh({ mode: "manual" }))).toBe(1);
    expect(
      defectMoreFilled(fresh({ handoverDate: null, mode: "manual" })),
    ).toBe(1);
  });

  it("counts every field that holds something", () => {
    expect(
      defectMoreFilled(
        fresh({
          locationDetail: "Fensterbank",
          discoveredOn: "2026-11-01",
          contactId: "c1",
          mode: "manual",
        }),
      ),
    ).toBe(4);
    expect(defectMoreFilled(fresh({ locationDetail: "   " }))).toBe(0);
  });
});

describe("defectMoreSummary", () => {
  it("names the deadline made from the handover date", () => {
    expect(defectMoreSummary(fresh())).toBe(
      m.defect_more_summary_auto({ date: formatDay("2028-03-01") }),
    );
  });

  it("names a date typed in, and says nothing until it is a date", () => {
    expect(
      defectMoreSummary(fresh({ mode: "manual", deadlineDate: "2027-05-04" })),
    ).toBe(m.defect_more_summary_date({ date: formatDay("2027-05-04") }));
    expect(defectMoreSummary(fresh({ mode: "manual" }))).toBe("");
  });

  it("says that no deadline means no reminder", () => {
    expect(defectMoreSummary(fresh({ mode: "none" }))).toBe(
      m.defect_more_summary_none(),
    );
    expect(defectMoreSummary(fresh({ handoverDate: null, mode: "auto" }))).toBe(
      m.defect_more_summary_none(),
    );
  });
});

describe("defaultDeadlineMode", () => {
  it("follows the handover date", () => {
    expect(defaultDeadlineMode("2026-03-01")).toBe("auto");
    expect(defaultDeadlineMode(null)).toBe("none");
  });
});

describe("defectMoreInvalid", () => {
  it.each([
    "locationDetail",
    "discoveredOn",
    "responsibleContactId",
    "deadlineDate",
    "deadlineSource",
  ])("opens the section for %s", (key) => {
    expect(defectMoreInvalid({ [key]: "x" })).toBe(true);
  });

  it.each(["title", "descriptionMd", "severity", "roomId", "assetId"])(
    "leaves it closed for %s",
    (key) => {
      expect(defectMoreInvalid({ [key]: "x" })).toBe(false);
    },
  );
});
