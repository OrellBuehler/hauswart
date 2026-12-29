import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_OWNER_TYPES,
  DOCUMENT_LINK_OWNER_TYPES,
  DOCUMENT_LINK_ROLES,
} from "#lib/api/enums.ts";
import {
  defaultRoleFor,
  documentFacts,
  documentOwnerLabels,
  documentRoleLabels,
  isLinkableOwner,
  linkedPlaces,
} from "./labels";

describe("document labels", () => {
  it("names every role and every owner type", () => {
    for (const role of DOCUMENT_LINK_ROLES) {
      expect(documentRoleLabels[role]().trim()).not.toBe("");
    }
    for (const owner of DOCUMENT_LINK_OWNER_TYPES) {
      expect(documentOwnerLabels[owner]().trim()).not.toBe("");
    }
  });

  it("suggests a role that exists for every owner type", () => {
    for (const owner of DOCUMENT_LINK_OWNER_TYPES) {
      expect(DOCUMENT_LINK_ROLES).toContain(defaultRoleFor(owner));
    }
    expect(defaultRoleFor("asset")).toBe("manual");
    expect(defaultRoleFor("room")).toBe("other");
  });
});

describe("isLinkableOwner", () => {
  it("accepts the owners a document can be linked to", () => {
    for (const owner of DOCUMENT_LINK_OWNER_TYPES) {
      expect(isLinkableOwner(owner)).toBe(true);
    }
  });

  it("refuses the care hints, the notes of an asset, the tire sets, the appointments, the receipt queue and the steps of a task, which the server refuses too", () => {
    expect(isLinkableOwner("asset_hint")).toBe(false);
    expect(isLinkableOwner("asset_note")).toBe(false);
    expect(isLinkableOwner("tire_set")).toBe(false);
    expect(isLinkableOwner("appointment")).toBe(false);
    expect(isLinkableOwner("ai_task")).toBe(false);
    expect(isLinkableOwner("task_step")).toBe(false);
    const refused = ATTACHMENT_OWNER_TYPES.filter((o) => !isLinkableOwner(o));
    expect(refused).toEqual([
      "asset_hint",
      "asset_note",
      "tire_set",
      "appointment",
      "ai_task",
      "task_step",
    ]);
  });
});

describe("documentFacts", () => {
  it("names the sender, the date and the pages", () => {
    const line = documentFacts({
      correspondentName: "Example Shop",
      createdDate: "2026-12-14",
      pageCount: 2,
    });
    expect(line.split(" · ")).toHaveLength(3);
    expect(line).toMatch(/^Example Shop · .*2026 · /);
  });

  it("leaves out what is not known", () => {
    expect(
      documentFacts({
        correspondentName: "Example Shop",
        createdDate: null,
        pageCount: null,
      }),
    ).toBe("Example Shop");
    expect(
      documentFacts({
        correspondentName: null,
        createdDate: null,
        pageCount: 0,
      }),
    ).toBe("");
  });
});

describe("linkedPlaces", () => {
  const link = (ownerTitle: string | null) => ({
    ownerType: "asset" as const,
    ownerTitle,
  });

  it("names up to two places and counts the rest", () => {
    expect(linkedPlaces([])).toBe("");
    expect(linkedPlaces([link("Boiler")])).toBe("Boiler");
    expect(linkedPlaces([link("Boiler"), link("Washer")])).toBe(
      "Boiler, Washer",
    );
    expect(
      linkedPlaces([link("Boiler"), link("Washer"), link("A"), link("B")]),
    ).toBe("Boiler, Washer +2");
  });

  it("falls back to the kind of thing when its title is gone", () => {
    expect(linkedPlaces([link(null)])).toBe(documentOwnerLabels.asset());
  });
});
