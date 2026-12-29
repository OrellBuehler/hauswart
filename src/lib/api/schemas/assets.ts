import { z } from "zod";
import { ASSET_KINDS, WARRANTY_SOURCES } from "../enums";
import {
  atLeastOne,
  dateSchema,
  idSchema,
  inputDateSchema,
  isoTimestampSchema,
  nullableText,
  paginated,
  paginationQuerySchema,
  queryBooleanSchema,
  slugSchema,
  markdownHtmlSchema,
} from "./common";
import { minorAmountSchema } from "./fields";
import { currencySchema } from "./household";
import { vehicleSummarySchema } from "./vehicles";

export const assetKindSchema = z.enum(ASSET_KINDS);

export const MAX_LIFE_YEARS = 100;

export const QR_SLUG_LENGTH = 10;
export const qrSlugSchema = z.string().regex(/^[a-z2-7]{10}$/, {
  error: "Not a valid QR slug.",
});

export const assetSchema = z
  .object({
    id: z.string(),
    kind: assetKindSchema,
    name: z.string(),
    slug: z.string(),
    qrSlug: z.string(),
    roomId: z.string().nullable(),
    roomName: z.string().nullable(),
    /**
     * The vehicle this asset belongs to (a roof box, a child seat); null for everything else and for every vehicle.
     * Servers from before these fields leave them out; read that as null.
     */
    parentAssetId: z.string().nullable().optional(),
    parentAssetName: z.string().nullable().optional(),
    category: z.string().nullable(),
    manufacturer: z.string().nullable(),
    model: z.string().nullable(),
    serialNumber: z.string().nullable(),
    /** What the barcode on it says. Servers from before this field leave it out; read that as null. */
    barcode: z.string().nullable().optional(),
    purchaseDate: dateSchema.nullable(),
    installedDate: dateSchema.nullable(),
    /**
     * How many years it is expected to last, counted from the installation or else the purchase; null = the household did not
     * say, and the cost forecast takes `usualLifeYears`. Servers from before these fields leave them out; read that as null.
     */
    expectedLifeYears: z.number().int().nullable().optional(),
    /** How long such a device usually lasts, judged by its name and category; null for one the server does not know. Derived, never stored. */
    usualLifeYears: z.number().int().nullable().optional(),
    /** What a new one is expected to cost, in minor units of `replacementCostCurrency`; null = the forecast takes what this one cost. */
    replacementCostMinor: z.number().int().nullable().optional(),
    replacementCostCurrency: z.string().nullable().optional(),
    warrantyUntil: dateSchema.nullable(),
    warrantyExtendedUntil: dateSchema.nullable(),
    /** `document`: the dates follow a linked receipt or warranty document; editing them switches to `manual`. */
    warrantySource: z.enum(WARRANTY_SOURCES),
    showOnEmergency: z.boolean(),
    notes: z.string().nullable(),
    notesHtml: markdownHtmlSchema,
    species: z.string().nullable(),
    light: z.string().nullable(),
    waterNotes: z.string().nullable(),
    photoAttachmentId: z.string().nullable(),
    /** The thumbnail (480 px WebP) of the photo, usable as `<img src>`; null without a photo. */
    photoUrl: z.string().nullable(),
    /** Opaque link to the same thing in another system (set by adapters); the pair is unique. */
    externalSource: z.string().nullable(),
    externalRef: z.string().nullable(),
    archivedAt: isoTimestampSchema.nullable(),
    commentCount: z.number().int(),
    /** Only for vehicles: the plate and the newest odometer reading. The full details are `/assets/{id}/vehicle`. */
    vehicle: vehicleSummarySchema.optional(),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
  })
  .meta({ id: "Asset" });
export type Asset = z.infer<typeof assetSchema>;

export const listAssetsQuerySchema = paginationQuerySchema.extend({
  kind: assetKindSchema.optional(),
  roomId: idSchema.optional(),
  /** Only the assets that belong to this vehicle (its accessories). */
  parentAssetId: idSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  includeArchived: queryBooleanSchema.optional(),
});
export const listAssetsResponseSchema = paginated(assetSchema);

export const assetByQrParamsSchema = z.object({ qrSlug: qrSlugSchema });

const assetFields = {
  kind: assetKindSchema,
  name: z.string().trim().min(1).max(120),
  slug: slugSchema,
  roomId: idSchema.nullable(),
  /** A vehicle's id: the asset belongs to that vehicle. Null leaves it unlinked. */
  parentAssetId: idSchema.nullable(),
  category: nullableText(64),
  manufacturer: nullableText(120),
  model: nullableText(120),
  serialNumber: nullableText(120),
  barcode: nullableText(200),
  purchaseDate: inputDateSchema.nullable(),
  installedDate: inputDateSchema.nullable(),
  expectedLifeYears: z.number().int().min(1).max(MAX_LIFE_YEARS).nullable(),
  replacementCostMinor: minorAmountSchema.nullable(),
  /** The household's when left out. */
  replacementCostCurrency: currencySchema.nullable(),
  warrantyUntil: inputDateSchema.nullable(),
  warrantyExtendedUntil: inputDateSchema.nullable(),
  showOnEmergency: z.boolean(),
  notes: nullableText(50_000),
  species: nullableText(120),
  light: nullableText(120),
  waterNotes: nullableText(2000),
  photoAttachmentId: idSchema.nullable(),
  externalSource: z.string().trim().min(1).max(64).nullable(),
  externalRef: z.string().trim().min(1).max(255).nullable(),
};

/** `kind` defaults to `device`; `slug` is derived from the name when omitted. */
export const createAssetRequestSchema = z.strictObject({
  kind: assetFields.kind.default("device"),
  name: assetFields.name,
  slug: assetFields.slug.optional(),
  roomId: assetFields.roomId.optional(),
  parentAssetId: assetFields.parentAssetId.optional(),
  category: assetFields.category.optional(),
  manufacturer: assetFields.manufacturer.optional(),
  model: assetFields.model.optional(),
  serialNumber: assetFields.serialNumber.optional(),
  barcode: assetFields.barcode.optional(),
  purchaseDate: assetFields.purchaseDate.optional(),
  installedDate: assetFields.installedDate.optional(),
  expectedLifeYears: assetFields.expectedLifeYears.optional(),
  replacementCostMinor: assetFields.replacementCostMinor.optional(),
  replacementCostCurrency: assetFields.replacementCostCurrency.optional(),
  warrantyUntil: assetFields.warrantyUntil.optional(),
  warrantyExtendedUntil: assetFields.warrantyExtendedUntil.optional(),
  showOnEmergency: assetFields.showOnEmergency.default(false),
  notes: assetFields.notes.optional(),
  species: assetFields.species.optional(),
  light: assetFields.light.optional(),
  waterNotes: assetFields.waterNotes.optional(),
  photoAttachmentId: assetFields.photoAttachmentId.optional(),
  externalSource: assetFields.externalSource.optional(),
  externalRef: assetFields.externalRef.optional(),
});
export type CreateAssetRequest = z.output<typeof createAssetRequestSchema>;

export const updateAssetRequestSchema = atLeastOne(
  z.strictObject({
    kind: assetFields.kind.optional(),
    name: assetFields.name.optional(),
    slug: assetFields.slug.optional(),
    roomId: assetFields.roomId.optional(),
    parentAssetId: assetFields.parentAssetId.optional(),
    category: assetFields.category.optional(),
    manufacturer: assetFields.manufacturer.optional(),
    model: assetFields.model.optional(),
    serialNumber: assetFields.serialNumber.optional(),
    barcode: assetFields.barcode.optional(),
    purchaseDate: assetFields.purchaseDate.optional(),
    installedDate: assetFields.installedDate.optional(),
    expectedLifeYears: assetFields.expectedLifeYears.optional(),
    replacementCostMinor: assetFields.replacementCostMinor.optional(),
    replacementCostCurrency: assetFields.replacementCostCurrency.optional(),
    warrantyUntil: assetFields.warrantyUntil.optional(),
    warrantyExtendedUntil: assetFields.warrantyExtendedUntil.optional(),
    showOnEmergency: assetFields.showOnEmergency.optional(),
    notes: assetFields.notes.optional(),
    species: assetFields.species.optional(),
    light: assetFields.light.optional(),
    waterNotes: assetFields.waterNotes.optional(),
    photoAttachmentId: assetFields.photoAttachmentId.optional(),
    externalSource: assetFields.externalSource.optional(),
    externalRef: assetFields.externalRef.optional(),
    archived: z.boolean().optional(),
  }),
);
export type UpdateAssetRequest = z.output<typeof updateAssetRequestSchema>;
