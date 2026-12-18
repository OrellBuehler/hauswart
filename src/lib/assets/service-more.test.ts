import { describe, expect, it } from "vitest";
import {
  serviceMoreFilled,
  serviceMoreInvalid,
  type ServiceMoreInput,
} from "./service-more";

const blank: ServiceMoreInput = {
  kind: "maintenance",
  description: "",
  contactId: null,
  cost: "",
  resolvedNoteIds: [],
};

describe("serviceMoreFilled", () => {
  it("holds nothing in a fresh form", () => {
    expect(serviceMoreFilled(blank)).toBe(0);
  });

  it("counts what differs from the default", () => {
    expect(
      serviceMoreFilled({
        kind: "repair",
        description: "  ",
        contactId: "c1",
        cost: "45.00",
        resolvedNoteIds: ["n1"],
      }),
    ).toBe(4);
  });

  it("does not count a blank cost or an empty contact", () => {
    expect(serviceMoreFilled({ ...blank, cost: "  ", contactId: "" })).toBe(0);
  });
});

describe("serviceMoreInvalid", () => {
  it("opens for an error inside, also one the server reports", () => {
    expect(serviceMoreInvalid({ costMinor: "keine Zahl" })).toBe(true);
    expect(serviceMoreInvalid({ descriptionMd: "zu lang" })).toBe(true);
    expect(serviceMoreInvalid({ contactId: "unbekannt" })).toBe(true);
  });

  it("stays closed for the essentials or an empty message", () => {
    expect(serviceMoreInvalid({ title: "x", date: "y", odometer: "z" })).toBe(
      false,
    );
    expect(serviceMoreInvalid({ costMinor: undefined })).toBe(false);
  });
});
