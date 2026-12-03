import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import { vehicleKindError } from "./kind-error";

const refused = (message: string, field = "kind") =>
  new ApiError("invalid_request", "Invalid request", {
    details: { body: { formErrors: [], fieldErrors: { [field]: [message] } } },
  });

describe("vehicleKindError", () => {
  it("names what the vehicle still holds, in the app's language", () => {
    const one = vehicleKindError(
      refused("Remove the vehicle's tire sets before changing its kind"),
    );
    expect(one).toContain("Reifensätze");
    expect(one).not.toContain("tire sets");

    const three = vehicleKindError(
      refused(
        "Remove the vehicle's saved details, odometer readings and tire sets before changing its kind",
      ),
    );
    expect(three).toContain("Fahrzeugangaben");
    expect(three).toContain("Kilometerstände");
    expect(three).toContain("Reifensätze");
  });

  it("names the accessories linked to the vehicle too", () => {
    const only = vehicleKindError(
      refused("Remove the vehicle's accessories before changing its kind"),
    );
    expect(only).toContain("Zubehör");
    expect(only).not.toContain("accessories");

    const all = vehicleKindError(
      refused(
        "Remove the vehicle's saved details, tire sets and accessories before changing its kind",
      ),
    );
    expect(all).toContain("Fahrzeugangaben");
    expect(all).toContain("Reifensätze");
    expect(all).toContain("Zubehör");
  });

  it("names the 3D model the vehicle holds too", () => {
    const only = vehicleKindError(
      refused("Remove the vehicle's 3D model before changing its kind"),
    );
    expect(only).toContain("3D-Modell");
    expect(only).not.toContain("3D model");

    const all = vehicleKindError(
      refused(
        "Remove the vehicle's saved details, tire sets, 3D model and accessories before changing its kind",
      ),
    );
    expect(all).toContain("Fahrzeugangaben");
    expect(all).toContain("Reifensätze");
    expect(all).toContain("3D-Modell");
    expect(all).toContain("Zubehör");
    expect(all).not.toContain("tire sets");
  });

  it("still answers when the wording is one it does not know", () => {
    const text = vehicleKindError(refused("Something else about the kind"));
    expect(text).toBeTruthy();
    expect(text).not.toContain("Something else");
  });

  it("is null for a field error on another field and for other errors", () => {
    expect(
      vehicleKindError(refused("Remove the vehicle's tire sets", "name")),
    ).toBeNull();
    expect(vehicleKindError(new ApiError("not_found", "nope"))).toBeNull();
    expect(vehicleKindError(new Error("boom"))).toBeNull();
    expect(vehicleKindError(undefined)).toBeNull();
  });
});
