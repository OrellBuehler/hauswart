import type { z } from "zod";
import type { AI_TASK_QUEUEABLE_KINDS, OdometerUnit } from "#lib/api/enums.ts";
import {
  AI_TASK_NOTE_MAX,
  createAiTaskRequestSchema,
} from "#lib/api/schemas/ai-tasks.ts";
import { MAX_ODOMETER_VALUE } from "#lib/api/schemas/vehicles.ts";
import { isValidDate } from "#lib/dates.ts";
import { formatNumber } from "#lib/format.ts";
import { newIdempotencyKey } from "#lib/idempotency.ts";
import { m } from "#lib/paraglide/messages.js";
import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
import { parseOdometerValue } from "#lib/vehicles/format.ts";
import {
  refusedMessage,
  refusedReading,
} from "#lib/vehicles/odometer-error.ts";
import type { BuiltBody } from "./form";

/** What goes into the queue: a receipt, or the receipt of a fill (or charge) of a car. */
export type ReceiptKind = (typeof AI_TASK_QUEUEABLE_KINDS)[number];

/** `?kind=fuel` opens the receipt of a fill; anything else is a plain receipt. */
export function parseReceiptKind(
  value: string | null | undefined,
): ReceiptKind {
  return value === "fuel" ? "fuel_receipt" : "receipt";
}

export type ReceiptDraft = {
  kind: ReceiptKind;
  note: string;
  /** The book the receipt is probably for; empty leaves it to whoever reads the receipt. */
  bookId: string;
  /** The device a plain receipt is probably for. */
  assetId: string;
  /** The car of a fuel receipt. */
  vehicleId: string;
  /** The odometer as typed (a fuel receipt only, as are the two below). */
  odometer: string;
  fullTank: boolean;
  fuelDate: string;
};

/**
 * How the receipt form starts: the car of the address is chosen, else the only one of the household. Without a car there
 * is no fuel receipt.
 */
export function newReceiptDraft(input: {
  today: string;
  cars: readonly { id: string }[];
  kind?: ReceiptKind | undefined;
  carId?: string | null | undefined;
}): ReceiptDraft {
  const requested = input.cars.find((car) => car.id === input.carId);
  const only = input.cars.length === 1 ? input.cars[0] : undefined;
  return {
    kind: input.cars.length > 0 ? (input.kind ?? "receipt") : "receipt",
    note: "",
    bookId: "",
    assetId: "",
    vehicleId: (requested ?? only)?.id ?? "",
    odometer: "",
    fullTank: true,
    fuelDate: input.today,
  };
}

export type ReceiptTaskInput = z.input<typeof createAiTaskRequestSchema>;

type FillFields = Pick<
  ReceiptTaskInput,
  "kind" | "assetId" | "odometer" | "fullTank" | "fuelDate"
>;

/** The fields only a fuel receipt has; its mistakes go into `errors` under the request's names. */
function fillFields(
  draft: ReceiptDraft,
  today: string,
  errors: Record<string, string>,
): FillFields {
  if (!draft.vehicleId) errors.assetId = m.fuel_receipt_vehicle_required();

  const reading = parseOdometerValue(draft.odometer, MAX_ODOMETER_VALUE);
  const odometer = typeof reading === "number" ? String(reading) : "";
  if (reading === null) errors.odometer = m.field_required();
  else if (
    !createAiTaskRequestSchema.shape.odometer.safeParse(odometer).success
  ) {
    errors.odometer = m.vehicle_odometer_invalid({
      max: formatNumber(MAX_ODOMETER_VALUE),
    });
  }

  if (!draft.fuelDate) errors.fuelDate = m.field_required();
  else if (!isValidDate(draft.fuelDate))
    errors.fuelDate = m.field_invalid_date();
  else if (draft.fuelDate > today) {
    errors.fuelDate = m.vehicle_odometer_date_future();
  }

  return {
    kind: "fuel_receipt",
    assetId: draft.vehicleId,
    odometer,
    fullTank: draft.fullTank ? "true" : "false",
    fuelDate: draft.fuelDate,
  };
}

/**
 * The multipart fields for putting a receipt in the queue, or the errors that stop it, keyed by the request's field
 * (`file`, `note`, and for a fuel receipt `assetId`, `odometer` and `fuelDate`).
 */
export function buildReceiptTaskBody(
  draft: ReceiptDraft,
  file: File | null,
  options: { today: string; idempotencyKey?: string | undefined },
): BuiltBody<ReceiptTaskInput> {
  const errors: Record<string, string> = {};
  if (!file) errors.file = m.quick_receipt_required();
  const note = draft.note.trim();
  if (note.length > AI_TASK_NOTE_MAX) {
    errors.note = m.field_too_long({ max: AI_TASK_NOTE_MAX });
  }
  const hints =
    draft.kind === "fuel_receipt"
      ? fillFields(draft, options.today, errors)
      : draft.assetId
        ? { assetId: draft.assetId }
        : {};
  if (!file || Object.keys(errors).length > 0) {
    return { body: undefined, errors };
  }
  return {
    body: {
      file,
      ...hints,
      ...(note ? { note } : {}),
      ...(draft.bookId ? { bookId: draft.bookId } : {}),
      ...(options.idempotencyKey
        ? { idempotencyKey: options.idempotencyKey }
        : {}),
    },
    errors,
  };
}

/** The idempotency key of the receipt form and what it last went out with. */
export type ReceiptKey = { key: string; sent: readonly unknown[] | null };

/**
 * The key for an upload about to go out. The same receipt sent again keeps its key, so a retry after a lost answer queues
 * nothing twice. Another photo or type, and for a fuel receipt another car, reading, fill type or day, is another receipt
 * and takes a new one. The note, the book and a plain receipt's device keep it: the server answers a changed book or
 * device with a 409, which says to look in the list.
 */
export function receiptKeyFor(
  current: ReceiptKey,
  body: ReceiptTaskInput,
): ReceiptKey {
  const sent = [
    body.file,
    body.kind,
    body.kind === "fuel_receipt" ? body.assetId : undefined,
    body.odometer,
    body.fullTank,
    body.fuelDate,
  ];
  const same =
    current.sent === null ||
    current.sent.every((value, i) => Object.is(value, sent[i]));
  return { key: same ? current.key : newIdempotencyKey(), sent };
}

/**
 * A refused upload at the fields it names. A reading out of order names the reading in the way, like the fuel log does,
 * and says that the date can be changed for a receipt from another day (`force` does not exist for a receipt, so the
 * server's English words, which name it, are never shown).
 */
export function receiptTaskErrors(
  err: unknown,
  context: { kind: ReceiptKind; unit: OdometerUnit },
): Record<string, string> {
  const refused = refusedReading(err, "odometer");
  if (refused) {
    const hint =
      refused.code === "lower_than_previous"
        ? m.fuel_receipt_day_older()
        : m.fuel_receipt_day_newer();
    return { odometer: `${refusedMessage(refused, context.unit)} ${hint}` };
  }
  const errors = apiFieldErrors(err);
  if (errors.assetId) {
    errors.assetId =
      context.kind === "fuel_receipt"
        ? m.fuel_receipt_vehicle_gone()
        : m.quick_receipt_device_gone();
  }
  if (errors.bookId) errors.bookId = m.quick_receipt_book_closed();
  if (errors.fuelDate) errors.fuelDate = m.vehicle_odometer_date_future();
  if (errors.odometer) {
    errors.odometer = m.vehicle_odometer_invalid({
      max: formatNumber(MAX_ODOMETER_VALUE),
    });
  }
  return errors;
}
