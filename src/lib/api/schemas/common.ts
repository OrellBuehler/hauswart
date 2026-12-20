import { z } from "zod";
import {
  MAX_DATE,
  MIN_DATE,
  isSupportedDate,
  isSupportedInstant,
} from "../../dates";
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
} from "../constants";
import { ERROR_CODES } from "../errors";
import { SCOPES } from "../scopes";

/** Instants on the wire: UTC ISO 8601 with milliseconds (`2026-01-31T09:15:00.000Z`). */
export const isoTimestampSchema = z.iso.datetime();

/** Instants a request may carry: on a supported date (`isSupportedInstant`). */
export const inputTimestampSchema = isoTimestampSchema.refine(
  (value) => isSupportedInstant(Date.parse(value)),
  { error: `Must be between ${MIN_DATE} and ${MAX_DATE}.`, abort: true },
);

/**
 * Calendar dates on the wire: `YYYY-MM-DD` in the household time zone. For responses; a request takes
 * `inputDateSchema`.
 */
export const dateSchema = z.iso.date();

/**
 * Calendar dates a request may carry (bodies and query strings): `YYYY-MM-DD` between `MIN_DATE` and
 * `MAX_DATE`. A stored date can lie outside, so responses keep `dateSchema`.
 */
export const inputDateSchema = z.stringFormat("date", isSupportedDate, {
  error: `Expected a date (YYYY-MM-DD) between ${MIN_DATE} and ${MAX_DATE}.`,
  abort: true,
});

export const idSchema = z.string().min(1).max(64);

/** The key a client chooses to make a retried request take effect once: the header `Idempotency-Key`, or `idempotencyKey` in some bodies. */
export const idempotencyKeySchema = z
  .string()
  .min(IDEMPOTENCY_KEY_MIN_LENGTH)
  .max(IDEMPOTENCY_KEY_MAX_LENGTH);

/** An `http://` or `https://` address with a host and without a user name or password. */
export function isHttpUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.hostname !== "" &&
    url.username === "" &&
    url.password === ""
  );
}

/** A web address a person or an assistant gives: trimmed, `isHttpUrl`, at most `max` characters. */
export function httpUrlSchema(max: number) {
  return z.string().trim().min(1).max(max).refine(isHttpUrl, {
    error:
      "Must be an http:// or https:// address without a user name or password.",
  });
}

export const idParamsSchema = z.object({ id: idSchema });

export const scopeSchema = z.enum(SCOPES);

export const errorCodeSchema = z.enum(ERROR_CODES);

export const errorEnvelopeSchema = z
  .object({
    error: z.object({
      code: errorCodeSchema,
      message: z.string(),
      details: z
        .unknown()
        .optional()
        .describe(
          "Depends on the error. A failed validation (`invalid_request`) has one object per part of the request that failed (`params`, `query`, `body`): `{formErrors: string[], fieldErrors: {<field>: string[]}}`, plus `unknownKeys: string[]` when the part has top-level keys the endpoint does not know (a field this server does not have yet). Field names and `unknownKeys` are the contract; the messages are English text and are not.",
        ),
    }),
  })
  .meta({ id: "ErrorEnvelope" });

export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

export const paginationQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE),
});

/** List response: `nextCursor` is null on the last page. */
export function paginated<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

export const emptySchema = z.null();

/** ms since epoch -> wire format. */
export function toIso(value: Date | number): string {
  return new Date(value).toISOString();
}

/** `?flag=true|false`; `z.coerce.boolean()` would read the string "false" as true. */
export const queryBooleanSchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

/** A PATCH body must change something. */
export function atLeastOne<T extends z.ZodType>(schema: T): T {
  return schema.refine((value) => Object.keys(value as object).length > 0, {
    error: "Provide at least one field to update.",
  }) as T;
}

/** Optional free text: trimmed, an empty string clears the field. */
export function nullableText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? null : value))
    .nullable();
}

/**
 * The rendering of a Markdown text field, named after it (`notes` -> `notesHtml`): sanitised and
 * ready for `{@html}`, the same markup as `Comment.bodyHtml`. Absent when the field is empty, on
 * a list that does not show it and on older servers: the plain text is the fallback.
 */
export const markdownHtmlSchema = z
  .string()
  .optional()
  .describe(
    "The Markdown text of the field it is named after (`notes` for `notesHtml`), rendered and sanitised for display, with the markup of `Comment.bodyHtml`. Absent when the text is empty or the endpoint does not render it; show the text itself then.",
  );

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    error:
      "Slug may only contain lowercase letters, digits and single hyphens.",
  });

/** The placeholder `response` of a `responseType: "binary"` endpoint: its handler returns a `Response`. */
export const binaryResponseSchema = z.custom<Response>(
  (value) => typeof Response !== "undefined" && value instanceof Response,
);
