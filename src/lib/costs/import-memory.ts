import { z } from "zod";
import {
  COST_BOOK_SPLIT_MODES,
  COST_CATEGORIES,
  COST_IMPORT_DATE_ORDERS,
  COST_IMPORT_PERSON_MODES,
  COST_IMPORT_PERSON_ROLES,
  COST_IMPORT_ROW_ACTIONS,
  COST_IMPORT_SHARE_UNITS,
} from "#lib/api/enums.ts";
import { COLUMN_FIELDS, type ImportForm } from "./import-form";

/*
 * What the person chose for a file, kept per file (its SHA-256, which the answer carries) in this browser. The rows of a
 * file booked before are only recognised as "already imported" when they are read the same way again; a row read with
 * another mapping is the error `imported_differently`. So choosing the same file again starts from the choices it was
 * booked with, not from the server's proposal.
 */

const PREFIX = "hauswart:cost-import";
/** Files remembered per person; the oldest is dropped beyond this. */
export const IMPORT_MEMORY_FILES = 20;

const keyFor = (userId: string) => `${PREFIX}:${userId}`;

const textCount = z.object({ text: z.string(), count: z.number() });
const category = z.enum(COST_CATEGORIES);

const formSchema = z.object({
  sheet: z.string().optional(),
  headerRow: z.number().int().min(0).optional(),
  columns: z.partialRecord(
    z.enum(COLUMN_FIELDS as [string, ...string[]]),
    z.number().int().min(0).nullable(),
  ),
  persons: z
    .object({
      mode: z.enum(COST_IMPORT_PERSON_MODES),
      shareUnit: z.enum(COST_IMPORT_SHARE_UNITS),
      columns: z.array(
        z.object({
          column: z.number().int().min(0),
          role: z.enum(COST_IMPORT_PERSON_ROLES),
          userId: z.string().nullable(),
        }),
      ),
    })
    .optional(),
  dateOrder: z.enum(COST_IMPORT_DATE_ORDERS).optional(),
  decimalSeparator: z.enum([".", ","]).optional(),
  defaults: z.object({
    bookId: z.string().optional(),
    paidByUserId: z.string().nullable().optional(),
    category: category.optional(),
    currency: z.string(),
    splitMode: z.enum(COST_BOOK_SPLIT_MODES).optional(),
  }),
  categoryMap: z.record(z.string(), category),
  bookMap: z.record(z.string(), z.string()),
  personMap: z.record(z.string(), z.string()),
  seen: z.object({
    categories: z.array(textCount),
    books: z.array(textCount),
    people: z.array(textCount),
  }),
  payments: z.enum(["settlement", "skip"]),
  includeDuplicates: z.boolean(),
  rowOverrides: z.record(z.string(), z.enum(COST_IMPORT_ROW_ACTIONS)),
});

const storedSchema = z.array(
  z.object({ sha256: z.string(), form: formSchema }),
);

type Stored = z.infer<typeof storedSchema>;

function read(userId: string): Stored {
  const text = localStorage.getItem(keyFor(userId));
  if (!text) return [];
  const parsed = storedSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    console.warn("remembered import choices unreadable");
    return [];
  }
  return parsed.data;
}

function write(userId: string, files: Stored) {
  if (files.length === 0) localStorage.removeItem(keyFor(userId));
  else localStorage.setItem(keyFor(userId), JSON.stringify(files));
}

/** The choices a file was booked with by this person, as a form that starts at the first page; null for none. */
export function loadImportChoices(
  userId: string,
  sha256: string,
): ImportForm | null {
  try {
    const hit = read(userId).find((file) => file.sha256 === sha256);
    if (!hit) return null;
    const form = hit.form;
    return {
      ...form,
      columns: form.columns as ImportForm["columns"],
      rowOverrides: Object.fromEntries(
        Object.entries(form.rowOverrides).map(([row, action]) => [
          Number(row),
          action,
        ]),
      ),
      offset: 0,
    };
  } catch (err) {
    console.warn("remembered import choices unreadable", err);
    return null;
  }
}

/** Keeps the choices a file was booked with (newest first, at most `IMPORT_MEMORY_FILES` files). */
export function rememberImportChoices(
  userId: string,
  sha256: string,
  form: ImportForm,
): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the page of the preview is not a choice
    const { offset, ...choices } = form;
    const files = read(userId).filter((file) => file.sha256 !== sha256);
    write(
      userId,
      [{ sha256, form: formSchema.parse(choices) }, ...files].slice(
        0,
        IMPORT_MEMORY_FILES,
      ),
    );
  } catch (err) {
    console.warn("import choices not stored", err);
  }
}

/** Drops the choices of a file (they no longer fit, or the person starts over). */
export function forgetImportChoices(userId: string, sha256: string): void {
  try {
    write(
      userId,
      read(userId).filter((file) => file.sha256 !== sha256),
    );
  } catch (err) {
    console.warn("import choices not cleared", err);
  }
}
