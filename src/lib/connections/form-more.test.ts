import { describe, expect, it } from "vitest";
import { keptMore, paperlessMore, paperlessMoreInvalid } from "./form-more";
import { readKeptSettings } from "./kept";

const paperless = (over: Partial<Parameters<typeof paperlessMore>[0]> = {}) =>
  paperlessMore({
    warrantyField: [],
    warrantyExtendedField: [],
    uploadTags: [],
    uploadCorrespondent: [],
    uploadStoragePath: [],
    shareGroups: [],
    writeBackNotes: false,
    appUrl: "",
    ...over,
  });

describe("paperlessMore", () => {
  it("is empty for nothing set", () => {
    expect(paperless()).toEqual({ filled: 0, summary: "" });
  });

  it("counts each setting inside once", () => {
    expect(
      paperless({
        warrantyField: [4],
        uploadTags: [1, 2],
        appUrl: " https://hauswart.example.org ",
      }).filled,
    ).toBe(3);
  });

  it("names writing a note into the document", () => {
    const result = paperless({ writeBackNotes: true });
    expect(result.filled).toBe(1);
    expect(result.summary).not.toBe("");
  });
});

describe("paperlessMoreInvalid", () => {
  it("opens for an error inside", () => {
    expect(paperlessMoreInvalid({ warrantyExtended: "same" })).toBe(true);
    expect(paperlessMoreInvalid({ appUrl: "bad" })).toBe(true);
  });

  it("stays closed without one or for an unknown field", () => {
    expect(paperlessMoreInvalid({})).toBe(false);
    expect(paperlessMoreInvalid({ appUrl: undefined })).toBe(false);
    expect(paperlessMoreInvalid({ sharedTags: "x" })).toBe(false);
  });
});

describe("keptMore", () => {
  it("is empty for the defaults", () => {
    expect(keptMore(readKeptSettings({}))).toEqual({ filled: 0, summary: "" });
  });

  it("counts what is set and names the invoice tasks", () => {
    const settings = {
      ...readKeptSettings({}),
      billTasks: true,
      billCostCategory: "utilities" as const,
      billCreditorFilter: ["Example Utility"],
      syncFrom: "2026-01-01",
    };
    const result = keptMore(settings);
    expect(result.filled).toBe(4);
    expect(result.summary).not.toBe("");
  });

  it("counts a first day without the tasks switch", () => {
    const settings = { ...readKeptSettings({}), syncFrom: "2026-01-01" };
    expect(keptMore(settings)).toEqual({ filled: 1, summary: "" });
  });
});
