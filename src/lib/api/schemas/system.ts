import { z } from "zod";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  version: z.string(),
  latestApps: z
    .object({ ios: z.string(), android: z.string() })
    .optional()
    .describe(
      "The newest version of each app that this server knows of, so an app can say that it is outdated. An older server leaves the field out.",
    ),
});

/** Loose on purpose: the document is generated, clients only need the envelope. */
export const openApiDocumentSchema = z.looseObject({
  openapi: z.string(),
  info: z.looseObject({ title: z.string(), version: z.string() }),
  paths: z.record(z.string(), z.unknown()),
});
