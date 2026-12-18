import { describe, expect, it } from "vitest";
import {
  partMoreFilled,
  partMoreInvalid,
  type PartMoreInput,
} from "./form-more";

const blank: PartMoreInput = {
  partNumber: "",
  supplier: "",
  shopUrl: "",
  price: "",
  reorderQty: 1,
  leadTimeDays: 14,
  notes: "",
};

describe("partMoreFilled", () => {
  it("holds nothing in a fresh form", () => {
    expect(partMoreFilled(blank)).toBe(0);
  });

  it("counts what differs from the default", () => {
    expect(
      partMoreFilled({
        partNumber: "F-100",
        supplier: "   ",
        shopUrl: "https://example.org/f",
        price: "12.50",
        reorderQty: 4,
        leadTimeDays: 7,
        notes: "Passt auch beim Vorgängermodell",
      }),
    ).toBe(6);
  });

  it("counts a typed quantity that is not a number as changed", () => {
    expect(partMoreFilled({ ...blank, reorderQty: undefined })).toBe(1);
  });
});

describe("partMoreInvalid", () => {
  it("opens for an error inside, also one the server reports", () => {
    expect(partMoreInvalid({ unitPriceMinor: "keine Zahl" })).toBe(true);
    expect(partMoreInvalid({ leadTimeDays: "zu gross" })).toBe(true);
    expect(partMoreInvalid({ shopUrl: "keine Adresse" })).toBe(true);
  });

  it("stays closed for the essentials or an empty message", () => {
    expect(
      partMoreInvalid({ name: "fehlt", minStock: "x", stockCount: "y" }),
    ).toBe(false);
    expect(partMoreInvalid({ notes: undefined })).toBe(false);
  });
});
