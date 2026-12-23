import { readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { aiTaskSchema, type AiTask } from "#lib/api/schemas/ai-tasks.ts";
import type { FuelLog } from "#lib/api/schemas/fuel-logs.ts";
import type { Notification } from "#lib/api/schemas/notifications.ts";
import { dateInZone, householdTimeZone } from "#lib/server/config.ts";
import { plainPng } from "#lib/server/files/test-images.ts";
import { createCaller, errorCode } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";

interface Refusal {
  error: {
    code: string;
    details?: {
      body?: { fieldErrors?: Record<string, string[]> };
      code?: string;
    };
  };
}

describe("fuel receipts over the API", () => {
  useTestDB();
  const files = useTestFilesDir();

  async function world() {
    const anna = await createTestUser({ displayName: "Anna", role: "admin" });
    const ben = await createTestUser({ displayName: "Ben" });
    const asAnna = createCaller({ session: loginTestUser(anna).token });
    const asBen = createCaller({ session: loginTestUser(ben).token });
    const assistant = createCaller({
      bearer: createTestToken(anna, {
        kind: "mcp",
        scopes: ["read", "write", "costs:write"],
      }).token,
    });
    const car = (
      await asAnna("POST", "/api/v1/assets", {
        json: { name: "Testauto", kind: "vehicle" },
      })
    ).body as { id: string };
    /** The multipart fields; a `null` leaves a field out. */
    const form = (over: Record<string, unknown> = {}) =>
      Object.fromEntries(
        Object.entries({
          file: new File([plainPng(64, 48) as BlobPart], "beleg.png", {
            type: "image/png",
          }),
          kind: "fuel_receipt",
          assetId: car.id,
          odometer: "48210",
          ...over,
        }).filter(([, value]) => value !== null),
      ) as Record<string, string | File>;
    const upload = async (over: Record<string, unknown> = {}) => {
      const r = await asAnna("POST", "/api/v1/ai-tasks", { form: form(over) });
      expect([r.res.status, r.body]).toEqual([201, expect.anything()]);
      return r.body as AiTask;
    };
    const fieldsOf = (body: unknown) =>
      Object.keys((body as Refusal).error.details?.body?.fieldErrors ?? {});
    return { anna, ben, asAnna, asBen, assistant, car, form, upload, fieldsOf };
  }

  it("takes the fields of the form and answers them back", async () => {
    const { upload, car } = await world();
    const task = await upload({
      odometer: "48210.5",
      fullTank: "false",
      fuelDate: "2026-01-15",
    });
    expect(task).toMatchObject({
      kind: "fuel_receipt",
      assetId: car.id,
      fuel: {
        odometer: 48_210.5,
        odometerUnit: "km",
        fullTank: false,
        date: "2026-01-15",
      },
    });
  });

  it("defaults to a full tank today, and gives other kinds a null fuel", async () => {
    const { upload, asAnna, form } = await world();
    const task = await upload();
    expect(task.fuel).toEqual({
      odometer: 48_210,
      odometerUnit: "km",
      fullTank: true,
      date: dateInZone(Date.now(), householdTimeZone()),
    });
    const plain = await asAnna("POST", "/api/v1/ai-tasks", {
      form: form({ kind: "receipt", odometer: null }),
    });
    expect([plain.res.status, (plain.body as AiTask).fuel]).toEqual([
      201,
      null,
    ]);
    // A server before 1.2.0 sends no `fuel` at all, which a client of this contract still reads.
    const older: Partial<AiTask> = { ...(plain.body as AiTask) };
    delete older.fuel;
    expect(aiTaskSchema.safeParse(older).success).toBe(true);
  });

  it.each([
    ["fullTank", "1"],
    ["fullTank", ""],
    ["fullTank", "yes"],
    ["fullTank", "TRUE"],
    ["odometer", ""],
    ["odometer", "abc"],
    ["odometer", "-5"],
    ["odometer", "1e3"],
    ["odometer", "0x10"],
    ["odometer", " 5"],
    ["odometer", "12,5"],
    ["odometer", "99999999"],
    ["fuelDate", "2026-13-01"],
    ["fuelDate", "10.06.2026"],
    ["fuelDate", ""],
  ])("refuses %s = %j", async (field, value) => {
    const { asAnna, form, fieldsOf } = await world();
    const r = await asAnna("POST", "/api/v1/ai-tasks", {
      form: form({ [field]: value }),
    });
    expect([r.res.status, errorCode(r), fieldsOf(r.body)]).toEqual([
      400,
      "invalid_request",
      [field],
    ]);
    expect(await readdir(files.dir)).toEqual([]);
  });

  it("names the field when the request lacks or has one too many", async () => {
    const { asAnna, form, fieldsOf, car } = await world();
    for (const [over, field] of [
      [{ odometer: null }, "odometer"],
      [{ assetId: null }, "assetId"],
      [{ kind: "receipt" }, "odometer"],
      [{ kind: "receipt", odometer: null, fullTank: "true" }, "fullTank"],
      [{ kind: "receipt", odometer: null, fuelDate: "2026-01-01" }, "fuelDate"],
      [{ fuelDate: "2999-01-01" }, "fuelDate"],
    ] as const) {
      const r = await asAnna("POST", "/api/v1/ai-tasks", {
        form: form({ assetId: car.id, ...over }),
      });
      expect([over, r.res.status, fieldsOf(r.body)]).toEqual([
        over,
        400,
        [field],
      ]);
    }
    expect(await readdir(files.dir)).toEqual([]);
  });

  it("refuses a reading below the vehicle's with the reading in the way", async () => {
    const { asAnna, car, form, fieldsOf } = await world();
    await asAnna("POST", `/api/v1/assets/${car.id}/odometer`, {
      json: { value: 50_000, date: "2026-01-01" },
    });
    const r = await asAnna("POST", "/api/v1/ai-tasks", { form: form() });
    expect([r.res.status, fieldsOf(r.body)]).toEqual([400, ["odometer"]]);
    expect((r.body as Refusal).error.details).toMatchObject({
      code: "lower_than_previous",
      field: "odometer",
      reading: { value: 50_000, date: "2026-01-01" },
    });
  });

  it("replays a retry with 200 after the fill was booked", async () => {
    const { asAnna, assistant, car, form } = await world();
    const body = form({ idempotencyKey: "fuel-key-0001" });
    const first = await asAnna("POST", "/api/v1/ai-tasks", { form: body });
    await assistant("POST", `/api/v1/assets/${car.id}/fuel-logs`, {
      json: { odometer: 49_000, quantity: 40, amountMinor: 7000 },
    });
    const again = await asAnna("POST", "/api/v1/ai-tasks", { form: body });
    expect([first.res.status, again.res.status]).toEqual([201, 200]);
    expect((again.body as AiTask).id).toBe((first.body as AiTask).id);
  });

  it("tells the uploader when their assistant booked it, and nobody else", async () => {
    const { asAnna, asBen, assistant, upload, car } = await world();
    const task = await upload();
    const fill = (
      await assistant("POST", `/api/v1/assets/${car.id}/fuel-logs`, {
        json: {
          odometer: task.fuel!.odometer,
          quantity: 40,
          amountMinor: 7000,
          station: "Muster Tankstelle",
          receiptTaskId: task.id,
        },
      })
    ).body as FuelLog;
    const done = await assistant(
      "POST",
      `/api/v1/ai-tasks/${task.id}/complete`,
      { json: { createdFuelLogIds: [fill.id] } },
    );
    expect(done.res.status).toBe(200);
    const list = async (call: ReturnType<typeof createCaller>) =>
      (
        (await call("GET", "/api/v1/notifications")).body as {
          items: Notification[];
        }
      ).items.filter((n) => n.kind === "receipt");
    expect(await list(asAnna)).toMatchObject([
      {
        titleKey: "notification_receipt_booked",
        params: { title: "Tanken Muster Tankstelle" },
        url: `/costs/${fill.costEntryId}`,
        readAt: null,
      },
    ]);
    expect(await list(asBen)).toEqual([]);
  });

  it("says nothing when the uploader dismissed it in the app, and tells them when another member did", async () => {
    const { asAnna, asBen, upload } = await world();
    const own = await upload();
    await asAnna("POST", `/api/v1/ai-tasks/${own.id}/dismiss`, { json: {} });
    const theirs = await upload({ odometer: "48211" });
    await asBen("POST", `/api/v1/ai-tasks/${theirs.id}/dismiss`, {
      json: { reason: "Kein Beleg" },
    });
    const items = (
      (await asAnna("GET", "/api/v1/notifications")).body as {
        items: Notification[];
      }
    ).items;
    expect(items.map((n) => [n.titleKey, n.params.reason, n.url])).toEqual([
      [
        "notification_receipt_dismissed_reason",
        "Kein Beleg",
        "/costs/receipts",
      ],
    ]);
  });
});
