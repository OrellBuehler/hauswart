import { describe, expect, it } from "vitest";
import { endpoints } from "#lib/api/registry.ts";
import { dueResultSchema } from "#lib/api/schemas/tasks.ts";
import type { VehicleTaskTemplate } from "#lib/vehicles/templates.ts";
import {
  VEHICLE_TEMPLATE_IDS,
  brakeFluid,
  mfk,
  service,
  tiresSummer,
  tiresWinter,
  vehicleTemplates,
  vignette,
  type VehicleTemplateContext,
} from "#lib/vehicles/templates.ts";
import { createTestUser, loginTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute } from "#lib/testing/route.ts";

const ON = "2026-10-10";
const ctx: VehicleTemplateContext = {
  assetId: "6f1c2d3e-0000-4000-8000-000000000001",
  firstRegistration: "2022-03-10",
  today: ON,
  locale: "de",
};

/** What the server says about a new task made from the template, as of `today`. */
async function evaluateNew(template: VehicleTaskTemplate, today = ON) {
  const { token: session } = loginTestUser(await createTestUser());
  const { res, body } = await callRoute(endpoints.tasksPreview, {
    session,
    json: { trigger: template.task.trigger, today },
  });
  expect(res.status).toBe(200);
  return dueResultSchema.parse(body);
}

describe("the tasks made from the vehicle templates", () => {
  useTestDB();

  it.each(VEHICLE_TEMPLATE_IDS)("%s always has a date", async (id) => {
    const template = vehicleTemplates(ctx).find((t) => t.id === id)!;
    const result = await evaluateNew(template);
    expect(result.status).not.toBe("unknown");
    expect(result.dueDate ?? result.estimate?.date).toBeTruthy();
  });

  it("winter tires are open when October is near", async () => {
    expect(await evaluateNew(tiresWinter(ctx))).toMatchObject({
      status: "open",
      dueDate: "2026-10-15",
      dueKind: "exact",
    });
  });

  it("summer tires wait for April", async () => {
    expect(await evaluateNew(tiresSummer(ctx))).toMatchObject({
      status: "ok",
      dueDate: "2027-04-15",
    });
  });

  it("the service shows its time limit before any odometer reading exists", async () => {
    expect(await evaluateNew(service(ctx))).toMatchObject({
      status: "ok",
      dueDate: "2027-10-10",
      dueKind: "exact",
      reasons: ["signal_missing"],
    });
  });

  it("the inspection is due on its date", async () => {
    expect(await evaluateNew(mfk(ctx, { date: "2027-02-15" }))).toMatchObject({
      status: "ok",
      dueDate: "2027-02-15",
    });
  });

  it.each([
    ["2027-01-25", "open"],
    ["2027-02-01", "overdue"],
  ])("on %s the vignette is %s", async (today, status) => {
    expect(await evaluateNew(vignette(ctx), today)).toMatchObject({ status });
  });

  it("brake fluid changed more than two years ago is overdue", async () => {
    const template = brakeFluid(ctx, { lastDone: "2024-01-15" });
    expect(await evaluateNew(template)).toMatchObject({
      status: "overdue",
      dueDate: "2026-01-15",
    });
  });
});
