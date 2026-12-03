import { describe, expect, it } from "vitest";
import { vehicleSetupHref } from "#lib/assets/links.ts";
import { fuelLogHref } from "#lib/vehicles/links.ts";
import {
  assetNotesHref,
  garageCostsHref,
  garageHref,
  garageListHref,
  newAccessoryHref,
} from "./links";
import { GARAGE_PARTS, parsePart } from "./parts";

describe("garageHref", () => {
  it("is the plain address of the car for the overview, with or without naming it", () => {
    expect(garageHref("abc")).toBe("/garage/abc");
    expect(garageHref("abc", "overview")).toBe("/garage/abc");
  });

  it.each(GARAGE_PARTS.filter((part) => part !== "overview"))(
    "names the part %s in the address",
    (part) => {
      expect(garageHref("abc", part)).toBe(`/garage/abc?part=${part}`);
    },
  );

  it("is read back by parsePart", () => {
    for (const part of GARAGE_PARTS) {
      const query = new URL(garageHref("abc", part), "http://localhost")
        .searchParams;
      expect(parsePart(query.get("part"))).toBe(part);
    }
  });

  it("encodes an id that is not a plain word", () => {
    expect(garageHref("a b/c")).toBe("/garage/a%20b%2Fc");
    expect(garageHref("a?b", "tires")).toBe("/garage/a%3Fb?part=tires");
  });
});

describe("the other addresses of the Garage", () => {
  it("lists the vehicles at /garage", () => {
    expect(garageListHref()).toBe("/garage");
  });

  it("opens the form of a new device that belongs to the car", () => {
    expect(newAccessoryHref("abc")).toBe("/assets/new?vehicle=abc");
    expect(newAccessoryHref("a b&c")).toBe("/assets/new?vehicle=a+b%26c");
  });

  it("opens the costs of a car for every year", () => {
    expect(garageCostsHref("abc")).toBe("/costs?asset=abc");
  });

  it("sends the fuel log to the energy part, at its card", () => {
    expect(fuelLogHref("abc")).toBe("/garage/abc?part=energy#fuel-log");
  });

  it("opens the dialog for the recurring tasks on a new car's overview", () => {
    expect(vehicleSetupHref("abc")).toBe("/garage/abc?termine=1");
  });

  it("sends the notes of any asset to the old address, which forwards a car to its service part", () => {
    expect(assetNotesHref("abc")).toBe(
      "/assets/abc?part=service&at=notes#notes",
    );
    expect(assetNotesHref("a b")).toBe(
      "/assets/a%20b?part=service&at=notes#notes",
    );
  });
});
