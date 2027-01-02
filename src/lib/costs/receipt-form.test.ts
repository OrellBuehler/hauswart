import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import { createAiTaskRequestSchema } from "#lib/api/schemas/ai-tasks.ts";
import {
  buildReceiptTaskBody,
  newReceiptDraft,
  parseReceiptKind,
  receiptKeyFor,
  receiptTaskErrors,
  type ReceiptDraft,
  type ReceiptKey,
} from "./receipt-form";

describe("the kind of receipt the address asks for", () => {
  it("is a fuel receipt for ?kind=fuel and a plain one for everything else", () => {
    expect(parseReceiptKind("fuel")).toBe("fuel_receipt");
    expect(parseReceiptKind(null)).toBe("receipt");
    expect(parseReceiptKind(undefined)).toBe("receipt");
    expect(parseReceiptKind("fuel_receipt")).toBe("receipt");
  });
});

describe("the receipt form as it opens", () => {
  const car = { id: "car1" };
  const second = { id: "car2" };
  const open = (over: Partial<Parameters<typeof newReceiptDraft>[0]> = {}) =>
    newReceiptDraft({ today: "2026-10-11", cars: [car, second], ...over });

  it("is today, filled up, with no reading", () => {
    expect(open()).toEqual({
      kind: "receipt",
      note: "",
      bookId: "",
      assetId: "",
      vehicleId: "",
      odometer: "",
      fullTank: true,
      fuelDate: "2026-10-11",
    });
  });

  it("chooses the only car there is, else the one asked for", () => {
    expect(open({ cars: [car] }).vehicleId).toBe("car1");
    expect(open({ carId: "car2" }).vehicleId).toBe("car2");
    expect(open({ carId: "gone" }).vehicleId).toBe("");
    expect(open({ cars: [car], carId: "gone" }).vehicleId).toBe("car1");
  });

  it("offers no fuel receipt to a household without a car", () => {
    expect(open({ kind: "fuel_receipt" }).kind).toBe("fuel_receipt");
    expect(open({ kind: "fuel_receipt", cars: [] }).kind).toBe("receipt");
  });
});

const receiptFile = new File(["x"], "beleg.jpg", { type: "image/jpeg" });
const plainDraft: ReceiptDraft = {
  kind: "receipt",
  note: "",
  bookId: "",
  assetId: "",
  vehicleId: "",
  odometer: "",
  fullTank: true,
  fuelDate: "2026-10-11",
};
const fuelDraft: ReceiptDraft = {
  ...plainDraft,
  kind: "fuel_receipt",
  vehicleId: "car1",
  odometer: "48'210",
};
const receipt = (
  draft: ReceiptDraft,
  file: File | null = receiptFile,
  idempotencyKey?: string,
) =>
  buildReceiptTaskBody(draft, file, {
    today: "2026-10-11",
    idempotencyKey,
  });

describe("the request for a receipt in the queue", () => {
  it("needs the file and nothing else", () => {
    expect(receipt(plainDraft, null)).toEqual({
      body: undefined,
      errors: { file: "Füge ein Foto oder eine PDF-Datei des Belegs an." },
    });
    expect(receipt(plainDraft).body).toEqual({ file: receiptFile });
  });

  it("sends the note trimmed and the hints that were chosen", () => {
    expect(
      receipt({
        ...plainDraft,
        note: "  Reparatur bar bezahlt ",
        bookId: "b1",
        assetId: "a1",
      }).body,
    ).toEqual({
      file: receiptFile,
      note: "Reparatur bar bezahlt",
      bookId: "b1",
      assetId: "a1",
    });
  });

  it("sends none of the fields of a fill with a plain receipt, whatever is left in the draft", () => {
    expect(
      receipt({
        ...fuelDraft,
        kind: "receipt",
        odometer: "keine Zahl",
        fullTank: false,
        fuelDate: "",
      }).body,
    ).toEqual({ file: receiptFile });
  });

  it("carries the key of the draft", () => {
    const key = "draft-of-this-save";
    expect(receipt(plainDraft, receiptFile, key).body).toEqual({
      file: receiptFile,
      idempotencyKey: key,
    });
    expect(receipt(plainDraft).body).not.toHaveProperty("idempotencyKey");
  });

  it("refuses a note the API would", () => {
    const result = receipt({ ...plainDraft, note: "x".repeat(1001) });
    expect(result.body).toBeUndefined();
    expect(result.errors.note).toBe("Höchstens 1000 Zeichen.");
    expect(
      receipt({ ...plainDraft, note: "x".repeat(1000) }).body,
    ).toBeDefined();
  });
});

describe("the request for a fuel receipt", () => {
  it("sends the car, the reading as a plain number, the fill type and the day", () => {
    expect(receipt(fuelDraft).body).toEqual({
      file: receiptFile,
      kind: "fuel_receipt",
      assetId: "car1",
      odometer: "48210",
      fullTank: "true",
      fuelDate: "2026-10-11",
    });
    expect(
      receipt({
        ...fuelDraft,
        odometer: " 48 210,5 ",
        fullTank: false,
        fuelDate: "2026-10-01",
        bookId: "b1",
        note: "Ladesäule",
        assetId: "a1",
      }).body,
    ).toEqual({
      file: receiptFile,
      kind: "fuel_receipt",
      assetId: "car1",
      odometer: "48210.5",
      fullTank: "false",
      fuelDate: "2026-10-01",
      bookId: "b1",
      note: "Ladesäule",
    });
  });

  it("is what the server's schema accepts", () => {
    const body = receipt({ ...fuelDraft, odometer: "0", fullTank: false }).body;
    expect(createAiTaskRequestSchema.safeParse(body).success).toBe(true);
  });

  it("asks for the car and the reading", () => {
    const result = receipt({ ...fuelDraft, vehicleId: "", odometer: "  " });
    expect(result.body).toBeUndefined();
    expect(result.errors).toEqual({
      assetId: "Wähle das Fahrzeug.",
      odometer: "Pflichtfeld.",
    });
  });

  it.each(["abc", "-1", "1e3", "100000000"])(
    "refuses %s as a reading",
    (odometer) => {
      const result = receipt({ ...fuelDraft, odometer });
      expect(result.body).toBeUndefined();
      expect(result.errors.odometer).toBeTruthy();
    },
  );

  it("refuses a day that is missing or still to come", () => {
    expect(receipt({ ...fuelDraft, fuelDate: "" }).errors.fuelDate).toBe(
      "Pflichtfeld.",
    );
    expect(
      receipt({ ...fuelDraft, fuelDate: "2026-10-12" }).errors.fuelDate,
    ).toBeTruthy();
    expect(
      receipt({ ...fuelDraft, fuelDate: "2026-02-30" }).errors.fuelDate,
    ).toBeTruthy();
  });

  it("names every mistake at once, the file included", () => {
    const result = receipt(
      { ...fuelDraft, vehicleId: "", odometer: "", fuelDate: "" },
      null,
    );
    expect(Object.keys(result.errors).sort()).toEqual([
      "assetId",
      "file",
      "fuelDate",
      "odometer",
    ]);
  });
});

describe("the key of an upload", () => {
  const first: ReceiptKey = { key: "first-key-0001", sent: null };
  const sentAs = (draft: ReceiptDraft, file: File = receiptFile) => {
    const body = receipt(draft, file).body;
    if (!body) throw new Error("the draft does not build");
    return receiptKeyFor(first, body);
  };
  const after = (
    previous: ReceiptKey,
    draft: ReceiptDraft,
    file: File = receiptFile,
  ) => {
    const body = receipt(draft, file).body;
    if (!body) throw new Error("the draft does not build");
    return receiptKeyFor(previous, body);
  };

  it("is kept for the first upload and for a plain retry", () => {
    const sent = sentAs(fuelDraft);
    expect(sent.key).toBe(first.key);
    expect(after(sent, fuelDraft).key).toBe(first.key);
    // the same number typed differently is the same reading
    expect(after(sent, { ...fuelDraft, odometer: "48210" }).key).toBe(
      first.key,
    );
  });

  it.each<[string, Partial<ReceiptDraft>]>([
    ["reading", { odometer: "48300" }],
    ["day", { fuelDate: "2026-10-10" }],
    ["fill type", { fullTank: false }],
    ["car", { vehicleId: "car2" }],
    ["type", { kind: "receipt" }],
  ])("is new when the %s changed", (_, change) => {
    const sent = sentAs(fuelDraft);
    const next = after(sent, { ...fuelDraft, ...change });
    expect(next.key).not.toBe(first.key);
    // and that one is kept for a retry of the changed receipt
    expect(after(next, { ...fuelDraft, ...change }).key).toBe(next.key);
  });

  it("is new for another photo", () => {
    const other = new File(["y"], "beleg.jpg", { type: "image/jpeg" });
    expect(after(sentAs(fuelDraft), fuelDraft, other).key).not.toBe(first.key);
    expect(after(sentAs(plainDraft), plainDraft, other).key).not.toBe(
      first.key,
    );
  });

  it("is new when a plain receipt becomes a fuel receipt", () => {
    expect(after(sentAs(plainDraft), fuelDraft).key).not.toBe(first.key);
  });

  it("stays when only the note, the book or a plain receipt's device changed", () => {
    const fill = sentAs(fuelDraft);
    expect(after(fill, { ...fuelDraft, note: "bar", bookId: "b1" }).key).toBe(
      first.key,
    );
    const plain = sentAs(plainDraft);
    expect(
      after(plain, { ...plainDraft, note: "bar", assetId: "a1" }).key,
    ).toBe(first.key);
  });
});

describe("the words for a refused upload", () => {
  const refused = (details: Record<string, unknown>) =>
    new ApiError("invalid_request", "Use force to save it anyway", {
      status: 400,
      details: { body: { fieldErrors: { odometer: ["x"] } }, ...details },
    });
  const fuel = { kind: "fuel_receipt", unit: "km" } as const;

  it("names the reading in the way and says that the day can be changed", () => {
    const lower = receiptTaskErrors(
      refused({
        code: "lower_than_previous",
        field: "odometer",
        reading: { value: 42410, date: "2026-10-05" },
      }),
      fuel,
    );
    expect(Object.keys(lower)).toEqual(["odometer"]);
    expect(lower.odometer?.replace(/[\u2019']/g, "")).toContain("42410 km");
    expect(lower.odometer).toContain("Ist der Beleg älter, ändere das Datum.");
    expect(lower.odometer).not.toContain("force");
    expect(lower.odometer).not.toContain("trotzdem");

    const higher = receiptTaskErrors(
      refused({
        code: "higher_than_next",
        field: "odometer",
        reading: { value: 42410, date: "2026-10-05" },
      }),
      { kind: "fuel_receipt", unit: "mi" },
    );
    expect(higher.odometer).toContain(" mi");
    expect(higher.odometer).toContain("ändere das Datum");
    expect(higher.odometer).not.toContain("trotzdem");
  });

  it("words every other field the server names, never its English", () => {
    const invalid = new ApiError("invalid_request", "nope", {
      status: 400,
      details: {
        body: {
          fieldErrors: {
            assetId: ["Unknown asset"],
            bookId: ["Archived"],
            fuelDate: ["In the future"],
            odometer: ["Too large"],
          },
        },
      },
    });
    const errors = receiptTaskErrors(invalid, fuel);
    expect(errors.assetId).toContain("Dieses Fahrzeug gibt es nicht mehr.");
    expect(errors.bookId).toContain("Buch");
    expect(errors.fuelDate).toBeTruthy();
    expect(errors.odometer).toBeTruthy();
    for (const message of Object.values(errors)) {
      expect(message).not.toMatch(/Unknown|Archived|future|large/);
    }
    expect(
      receiptTaskErrors(invalid, { kind: "receipt", unit: "km" }).assetId,
    ).toContain("Dieses Gerät gibt es nicht mehr.");
  });

  it("says nothing at a field for any other failure", () => {
    expect(receiptTaskErrors(new TypeError("Failed to fetch"), fuel)).toEqual(
      {},
    );
    expect(
      receiptTaskErrors(
        new ApiError("rate_limited", "slow down", { status: 429 }),
        fuel,
      ),
    ).toEqual({});
  });
});
