import { z } from "zod";
import { isApiError } from "../../../src/lib/api/errors";
import { VEHICLE_FUEL_TYPES } from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { Asset } from "../../../src/lib/api/schemas/assets";
import type { Task } from "../../../src/lib/api/schemas/tasks";
import type { OdometerSummary } from "../../../src/lib/api/schemas/vehicles";
import { plateKey } from "../../../src/lib/vehicles/plate";
import type { ToolContext } from "../context";
import { ToolError } from "../errors";
import { moreHint, plural, taskRow } from "../format";
import { searchText } from "../search-text";
import { defineTool } from "../tool";

import { date, paging } from "../input";
export const vehicleRef = z
  .string()
  .describe("Vehicle: its id, its name or its plate (spaces do not matter)");

export const vehicleLabel = (v: Asset) =>
  v.vehicle?.plate ? `${v.name}, ${v.vehicle.plate}` : v.name;

async function allVehicles(
  ctx: ToolContext,
  includeArchived = false,
): Promise<Asset[]> {
  const vehicles: Asset[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.api.call(endpoints.assetsList, {
      query: {
        kind: "vehicle",
        cursor,
        limit: 200,
        ...(includeArchived ? { includeArchived: "true" as const } : {}),
      },
    });
    vehicles.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return vehicles;
}

/** A vehicle by id, exact name or plate; a part of a name or plate works when it is unambiguous. */
export async function resolveVehicle(
  ctx: ToolContext,
  ref: string,
): Promise<Asset> {
  const search = searchText("give the vehicle's id, name or plate", ref);
  if (search.text.length <= 64) {
    try {
      const asset = await ctx.api.call(endpoints.assetsGet, {
        params: { id: search.text },
      });
      if (asset.kind === "vehicle") return asset;
      throw new ToolError(
        "invalid_request",
        `"${asset.name}" is a ${asset.kind}, not a vehicle.`,
      );
    } catch (err) {
      if (!isApiError(err) || err.code !== "not_found") throw err;
    }
  }
  const active = await allVehicles(ctx);
  const wanted = search.text.toLowerCase();
  const plate = plateKey(search.text);
  const platesOf = (v: Asset) =>
    v.vehicle?.plate ? plateKey(v.vehicle.plate) : "";
  const matching = (vehicles: Asset[]) => {
    const exact = vehicles.filter(
      (v) =>
        v.name.trim().toLowerCase() === wanted ||
        (plate !== "" && platesOf(v) === plate),
    );
    return exact.length > 0
      ? exact
      : vehicles.filter(
          (v) =>
            v.name.toLowerCase().includes(wanted) ||
            (plate !== "" && platesOf(v).includes(plate)),
        );
  };
  let vehicles = active;
  let hits = matching(vehicles);
  // An archived vehicle keeps its accessories and its history: it is found by name once no active one answers.
  if (hits.length === 0) {
    vehicles = await allVehicles(ctx, true);
    hits = matching(vehicles);
    if (hits.length === 0) vehicles = active;
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    throw new ToolError(
      "invalid_request",
      `Vehicle "${ref}" is ambiguous; use the id. Candidates: ${hits.map((v) => `${vehicleLabel(v)} (${v.id})`).join(", ")}`,
    );
  }
  const other = (
    await ctx.api.call(endpoints.assetsList, {
      query: { q: search.q, limit: 10 },
    })
  ).items.find((a) => a.name.trim().toLowerCase() === wanted);
  if (other) {
    throw new ToolError(
      "invalid_request",
      `"${other.name}" is a ${other.kind}, not a vehicle.`,
    );
  }
  throw new ToolError(
    "not_found",
    `No vehicle matches "${ref}". Known vehicles: ${vehicles.map(vehicleLabel).join("; ") || "none"}.`,
  );
}

const odometerText = (o: OdometerSummary | null | undefined) =>
  o ? `${o.value} ${o.unit} on ${o.date}` : "no odometer reading yet";

/** What a vehicle's accessory shows: enough to recognise it and know its warranty; `get_asset` has the rest. */
const accessoryRow = (a: Asset) => ({
  id: a.id,
  name: a.name,
  kind: a.kind,
  manufacturer: a.manufacturer,
  model: a.model,
  purchaseDate: a.purchaseDate,
  warrantyUntil: a.warrantyUntil,
  warrantyExtendedUntil: a.warrantyExtendedUntil,
});

const needsAttention = (t: Task) =>
  t.state?.status === "overdue" ||
  t.state?.status === "due" ||
  t.state?.status === "open";

export const getVehicle = defineTool({
  name: "get_vehicle",
  title: "Get a vehicle",
  description:
    "A vehicle (an asset of kind vehicle) with its details - plate, VIN, registration number, first registration, fuel, tire sizes, where it is kept - the latest odometer reading and its date, its open tasks with their due state (service, tire change, inspection, ...), its accessories (roof box, child seat, ...: ordinary assets linked to it, with manufacturer, model, purchase date and warranty; read one in full with get_asset) and, when the household uploaded one for the Garage, its 3D model (model3d: file name and size; the file itself is not offered). The vehicle is given by id, name or plate.",
  mode: "read",
  input: { vehicle: vehicleRef },
  async handler({ vehicle: ref }, ctx) {
    const asset = await resolveVehicle(ctx, ref);
    const [details, tasks, accessories, users] = await Promise.all([
      ctx.api.call(endpoints.vehiclesGet, { params: { id: asset.id } }),
      ctx.api.call(endpoints.tasksList, {
        query: { assetId: asset.id, limit: 100 },
      }),
      ctx.api.call(endpoints.assetsList, {
        query: { parentAssetId: asset.id, limit: 100 },
      }),
      ctx.users(),
    ]);
    const attention = tasks.items.filter(needsAttention).length;
    return {
      summary: `${vehicleLabel(asset)}: ${odometerText(details.odometer)}; ${plural(tasks.items.length, "open task")}${attention > 0 ? `, ${attention} need attention` : ""}; ${plural(accessories.items.length, "accessory", "accessories")}${accessories.nextCursor ? " or more" : ""}.`,
      data: {
        id: asset.id,
        name: asset.name,
        manufacturer: asset.manufacturer,
        model: asset.model,
        plate: details.plate,
        vin: details.vin,
        registrationNumber: details.registrationNumber,
        firstRegistration: details.firstRegistration,
        fuel: details.fuelType,
        tireSizeSummer: details.tireSizeSummer,
        tireSizeWinter: details.tireSizeWinter,
        location: details.location,
        notes: details.notes,
        odometerUnit: details.odometerUnit,
        odometer: details.odometer,
        model3d: details.model
          ? { filename: details.model.filename, size: details.model.size }
          : null,
        archived: asset.archivedAt ? true : null,
        tasks: tasks.items.map((t) => taskRow(t, users)),
        tasksTruncated: tasks.nextCursor ? true : null,
        accessories: accessories.items.map(accessoryRow),
        accessoriesTruncated: accessories.nextCursor ? true : null,
      },
    };
  },
});

export const recordOdometer = defineTool({
  name: "record_odometer",
  title: "Record an odometer reading",
  description:
    "Records the odometer of a vehicle (id, name or plate) in its own unit (km or mi): value is what the display shows, date defaults to today and cannot be in the future. A value lower than the reading before it is refused as a typo; pass force: true only when the instrument cluster was replaced. Tasks that count on the odometer (a service every 15000 km) move at once; the result lists the vehicle's tasks that need attention.",
  mode: "create",
  input: {
    vehicle: vehicleRef,
    value: z.number().finite().min(0).max(10_000_000),
    date: date.optional(),
    note: z.string().trim().optional(),
    force: z.boolean().optional(),
  },
  async handler({ vehicle: ref, ...rest }, ctx) {
    const asset = await resolveVehicle(ctx, ref);
    const reading = await ctx.api.call(endpoints.odometerCreate, {
      params: { id: asset.id },
      body: rest,
    });
    const [details, tasks, users] = await Promise.all([
      ctx.api.call(endpoints.vehiclesGet, { params: { id: asset.id } }),
      ctx.api.call(endpoints.tasksList, {
        query: { assetId: asset.id, limit: 100 },
      }),
      ctx.users(),
    ]);
    const unit = details.odometerUnit;
    return {
      summary: `Recorded ${reading.value} ${unit} for ${vehicleLabel(asset)} on ${reading.date}.`,
      data: {
        id: reading.id,
        vehicle: asset.name,
        vehicleId: asset.id,
        date: reading.date,
        value: reading.value,
        unit,
        note: reading.note,
        current: details.odometer,
        tasksNeedingAttention: tasks.items
          .filter(needsAttention)
          .map((t) => taskRow(t, users)),
      },
    };
  },
});

const text = (max: number) => z.string().trim().max(max).nullable();

export const setVehicleDetails = defineTool({
  name: "set_vehicle_details",
  title: "Set a vehicle's details",
  description:
    "Changes the registration details of a vehicle (id, name or plate): plate, VIN, registrationNumber (the number of the registration document, in Switzerland the Stammnummer), firstRegistration (YYYY-MM-DD), fuel, the tire sizes for summer and winter ('205/55 R16 91V'), location (where it is kept), odometerUnit and notes. Only the fields you pass change, and null clears one. odometerUnit (km or mi) relabels the readings, it does not convert them. Name, manufacturer, model and purchase date belong to the asset: update_asset.",
  mode: "update",
  input: {
    vehicle: vehicleRef,
    plate: text(32).optional(),
    vin: text(32).optional(),
    registrationNumber: text(32).optional(),
    firstRegistration: date.nullable().optional(),
    fuel: z.enum(VEHICLE_FUEL_TYPES).nullable().optional(),
    tireSizeSummer: text(64).optional(),
    tireSizeWinter: text(64).optional(),
    location: text(200).optional(),
    odometerUnit: z.enum(["km", "mi"]).optional(),
    notes: text(20_000).optional().describe("Markdown"),
  },
  async handler({ vehicle: ref, fuel, ...rest }, ctx) {
    const asset = await resolveVehicle(ctx, ref);
    const changes = Object.fromEntries(
      Object.entries({ ...rest, fuelType: fuel }).filter(
        ([, v]) => v !== undefined,
      ),
    );
    if (Object.keys(changes).length === 0) {
      throw new ToolError(
        "invalid_request",
        "Nothing to change: pass at least one field.",
      );
    }
    const current = await ctx.api.call(endpoints.vehiclesGet, {
      params: { id: asset.id },
    });
    const saved = await ctx.api.call(endpoints.vehiclesPut, {
      params: { id: asset.id },
      body: {
        plate: current.plate,
        vin: current.vin,
        registrationNumber: current.registrationNumber,
        firstRegistration: current.firstRegistration,
        fuelType: current.fuelType,
        tireSizeSummer: current.tireSizeSummer,
        tireSizeWinter: current.tireSizeWinter,
        location: current.location,
        odometerUnit: current.odometerUnit,
        notes: current.notes,
        costBookId: current.costBookId,
        ...changes,
      },
    });
    return {
      summary: `Saved the details of ${saved.plate ? `${asset.name}, ${saved.plate}` : asset.name}.`,
      data: {
        id: asset.id,
        name: asset.name,
        plate: saved.plate,
        vin: saved.vin,
        registrationNumber: saved.registrationNumber,
        firstRegistration: saved.firstRegistration,
        fuel: saved.fuelType,
        tireSizeSummer: saved.tireSizeSummer,
        tireSizeWinter: saved.tireSizeWinter,
        location: saved.location,
        notes: saved.notes,
        odometerUnit: saved.odometerUnit,
      },
    };
  },
});

export const listOdometerReadings = defineTool({
  name: "list_odometer_readings",
  title: "List a vehicle's odometer readings",
  description:
    "Every odometer reading of a vehicle (id, name or plate), newest first, with its source: manual (typed in, record_odometer) or the completion, service log entry, fill or tire change that wrote it.",
  mode: "read",
  input: { vehicle: vehicleRef, ...paging },
  async handler({ vehicle: ref, ...query }, ctx) {
    const asset = await resolveVehicle(ctx, ref);
    const page = await ctx.api.call(endpoints.odometerList, {
      params: { id: asset.id },
      query,
    });
    return {
      summary: `${plural(page.items.length, "reading")} of ${vehicleLabel(asset)}.${moreHint(page.nextCursor)}`,
      data: {
        vehicleId: asset.id,
        readings: page.items.map((r) => ({
          id: r.id,
          date: r.date,
          value: r.value,
          source: r.source,
          note: r.note,
        })),
        nextCursor: page.nextCursor,
      },
    };
  },
});

export const removeOdometerReading = defineTool({
  name: "remove_odometer_reading",
  title: "Remove a wrong odometer reading",
  description:
    "Removes a manual odometer reading (id from list_odometer_readings), to correct a typo: record the right value with record_odometer afterwards. A reading written by a completion, service log entry, fill or tire change is refused; correct that record instead.",
  mode: "undo",
  input: { id: z.string() },
  async handler({ id }, ctx) {
    await ctx.api.call(endpoints.odometerDelete, { params: { id } });
    return { summary: "Removed the reading.", data: { id } };
  },
});

export const vehicleTools = [
  getVehicle,
  recordOdometer,
  setVehicleDetails,
  listOdometerReadings,
  removeOdometerReading,
];
