import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { Asset } from "#lib/api/schemas/assets.ts";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import type { ReceiptKind } from "#lib/costs/receipt-form.ts";
import ReceiptForm from "./receipt-form.svelte";

const asset = (over: Partial<Asset>): Asset =>
  ({
    id: "d1",
    kind: "device",
    name: "Waschmaschine",
    roomName: null,
    ...over,
  }) as Asset;

const car = (id: string, name: string, unit: "km" | "mi" = "km") =>
  asset({
    id,
    kind: "vehicle",
    name,
    vehicle: {
      plate: null,
      odometer: { value: 42410, date: "2026-10-05", unit },
    },
  });

const book = (id: string, name: string) =>
  ({
    id,
    name,
    icon: "home",
    archivedAt: null,
    group: false,
  }) as unknown as CostBook;

const html = (
  assets: Asset[],
  props: { requestedKind?: ReceiptKind; fromCarId?: string | null } = {},
) =>
  render(ReceiptForm as never, {
    props: {
      books: [book("b1", "Haushalt"), book("b2", "Auto")],
      assets,
      today: "2026-10-11",
      ...props,
    } as never,
  }).body;

describe("the form for a receipt in the queue", () => {
  it("offers no fuel receipt to a household without a car", () => {
    const body = html([asset({})], { requestedKind: "fuel_receipt" });
    expect(body).not.toContain("Tankbeleg");
    expect(body).not.toContain('id="queue-odometer"');
    expect(body).toContain('id="queue-asset"');
    expect(body).toContain('id="queue-note"');
  });

  it("asks which kind it is once there is a car, and starts with a plain receipt", () => {
    const body = html([asset({}), car("car1", "Kombi")]);
    expect(body).toContain('aria-label="Art des Belegs"');
    expect(body).toContain("Tankbeleg");
    expect(body).toContain('id="queue-asset"');
    expect(body).not.toContain('id="queue-odometer"');
    expect(body).not.toContain('id="queue-fuel-date"');
  });

  it("asks a fuel receipt for the car, the reading, the fill type and the day", () => {
    const body = html([asset({}), car("car1", "Kombi")], {
      requestedKind: "fuel_receipt",
    });
    expect(body).toContain("Kombi");
    expect(body).toContain('id="queue-odometer"');
    expect(body).toContain("Stand (km)");
    expect(body).toContain('inputmode="decimal"');
    expect(body).toContain("Voll getankt");
    const day = /<input[^>]*id="queue-fuel-date"[^>]*>/.exec(body)?.[0];
    expect(day).toContain('value="2026-10-11"');
    expect(day).toContain('max="2026-10-11"');
    // the general device picker and the hint about books for people outside are not for this kind
    expect(body).not.toContain('id="queue-asset"');
    expect(body).toContain("Weitere Angaben");
  });

  it("does not fill in the newest reading: what is sent has to be typed", () => {
    const body = html([car("car1", "Kombi")], {
      requestedKind: "fuel_receipt",
    });
    expect(body).not.toContain('value="42410"');
  });

  it("uses the car's unit", () => {
    const body = html([car("car1", "Pickup", "mi")], {
      requestedKind: "fuel_receipt",
    });
    expect(body).toContain("Stand (mi)");
  });

  it("asks to choose the car first when there are several", () => {
    const body = html([car("car1", "Kombi"), car("car2", "Kleinwagen")], {
      requestedKind: "fuel_receipt",
    });
    expect(body).toContain("Wähle zuerst das Fahrzeug.");
    expect(body).not.toContain('aria-checked="true" aria-label="Kombi"');
  });

  it("leads back to the fuel log it was opened from", () => {
    const body = html([car("car1", "Kombi"), car("car2", "Kleinwagen")], {
      requestedKind: "fuel_receipt",
      fromCarId: "car2",
    });
    expect(body).toContain('href="/garage/car2?part=energy#fuel-log"');
    expect(body).not.toContain("Wähle zuerst das Fahrzeug.");
    expect(
      html([car("car1", "Kombi")], { requestedKind: "fuel_receipt" }),
    ).toContain('href="/costs/receipts"');
  });
});
