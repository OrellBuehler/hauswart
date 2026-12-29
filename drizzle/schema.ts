import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_ENTITY_TYPES,
  ACTIVITY_SOURCES,
  APNS_ENVIRONMENTS,
  AI_TASK_CLOSED_VIA,
  AI_TASK_KINDS,
  AI_TASK_STATUSES,
  ASSET_CONTACT_ROLES,
  ASSET_KINDS,
  ASSET_NOTE_STATUSES,
  ASSIGN_MODES,
  APPOINTMENT_STATUSES,
  ATTACHMENT_OWNER_TYPES,
  CALENDAR_ITEM_KINDS,
  CALENDAR_LINK_STATUSES,
  CALENDAR_PROVIDERS,
  COMMENT_ENTITY_TYPES,
  COMPLETION_KINDS,
  COMPLETION_SOURCES,
  CONTACT_KINDS,
  COST_BOOK_SPLIT_MODES,
  COST_BUDGET_PERIODS,
  COST_CATEGORIES,
  COST_DEDUCTIBLE,
  COST_FORECAST_CHOICES,
  COST_FORECAST_SOURCES,
  COST_RECURRENCE_ERRORS,
  COST_RECURRENCE_FREQUENCIES,
  COST_SOURCES,
  COST_SPLIT_MODES,
  COST_TAG_COLORS,
  DEFECT_DEADLINE_SOURCES,
  DEFECT_EVENT_TYPES,
  DEFECT_SEVERITIES,
  DEFECT_STATUSES,
  DELIVERY_STATUSES,
  DOCUMENT_LINK_OWNER_TYPES,
  DOCUMENT_LINK_ROLES,
  DOCUMENT_PROVIDERS,
  DOCUMENT_UPLOAD_STATUSES,
  DOC_SECTIONS,
  DUE_KINDS,
  DUE_STATUSES,
  FEED_SCOPES,
  FINANCE_SUGGESTION_KINDS,
  FINANCE_SUGGESTION_STATUSES,
  FUEL_UNITS,
  GUEST_SECTIONS,
  HINT_KINDS,
  INSURANCE_PREMIUM_PERIODS,
  INSURANCE_RENEWALS,
  INSURANCE_TYPES,
  INTEGRATION_KINDS,
  INTEGRATION_STATUSES,
  NOTIFICATION_KINDS,
  NOTIFICATION_TARGET_CHANNELS,
  NOTIFICATION_TITLE_KEYS,
  NOTIFY_MODES,
  ODOMETER_SOURCES,
  ODOMETER_UNITS,
  PART_MOVEMENT_REASONS,
  PREPARATION_KINDS,
  ROTATION_STRATEGIES,
  SERVICE_LOG_KINDS,
  TASK_CATEGORIES,
  TASK_PRIORITIES,
  TASK_SOURCES,
  TIRE_EVENT_KINDS,
  TIRE_SEASONS,
  TOKEN_KINDS,
  USER_LOCALES,
  USER_ROLES,
  VEHICLE_FUEL_TYPES,
  WARRANTY_SOURCES,
  type VehicleModelPart,
} from "#lib/api/enums.ts";
import type { ActivityChange } from "#lib/api/schemas/activity.ts";
import type { FloorPlanGeometry } from "#lib/api/schemas/floor-plans.ts";
import type { Scope } from "#lib/api/scopes.ts";
import type { Minor } from "#lib/money.ts";

export { TOKEN_KINDS, USER_LOCALES, USER_ROLES };
export type { TokenKind, UserLocale, UserRole } from "#lib/api/enums.ts";

export const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`)
    .$onUpdate(() => new Date()),
};

export const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

export const minor = (name: string) => integer(name).$type<Minor>();

export const users = sqliteTable("users", {
  id: id(),
  username: text("username").notNull().unique(),
  displayName: text("display_name"),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: USER_ROLES }).notNull().default("member"),
  locale: text("locale", { enum: USER_LOCALES }).notNull().default("de"),
  /** Share of shared household costs this user bears, in basis points (5000 = 50%). */
  ownershipBps: integer("ownership_bps").notNull().default(5000),
  ...timestamps,
});

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    /** Last step-up authentication; gates sensitive changes. */
    reauthAt: integer("reauth_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const AUTH_EVENT_TYPES = [
  "setup_completed",
  "user_created",
  "role_changed",
  "password_reset",
  "password_changed",
  "token_created",
  "token_revoked",
  "two_factor_enabled",
  "two_factor_disabled",
  "recovery_codes_renewed",
  "recovery_code_used",
  "passkey_added",
  "passkey_removed",
] as const;
export type AuthEventType = (typeof AUTH_EVENT_TYPES)[number];

/** Audit trail of security-relevant changes. Never stores secrets, codes or credentials. */
export const authEvents = sqliteTable(
  "auth_events",
  {
    id: id(),
    userId: text("user_id").notNull(),
    actorId: text("actor_id").notNull(),
    type: text("type", { enum: AUTH_EVENT_TYPES }).notNull(),
    ...timestamps,
  },
  (t) => [index("auth_events_user_id_idx").on(t.userId)],
);

/** Two-step sign-in of a user. It is on once `confirmedAt` is set; before that the row holds a secret being set up. */
export const twoFactor = sqliteTable("two_factor", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** The authenticator app's secret, encrypted (`encryptSecret`). */
  secret: text("secret").notNull(),
  confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
  /** The 30-second step of the last accepted code: a code works once. */
  lastUsedStep: integer("last_used_step"),
  ...timestamps,
});

/** One-time codes for a lost authenticator app. Only their sha256 is stored. */
export const recoveryCodes = sqliteTable(
  "recovery_codes",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("recovery_codes_user_hash_idx").on(t.userId, t.codeHash)],
);

/** Passkeys (WebAuthn credentials) a user signs in with. Only the public key is known here. */
export const passkeys = sqliteTable(
  "passkeys",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    credentialId: text("credential_id").notNull().unique(),
    /** COSE key as base64url. */
    publicKey: text("public_key").notNull(),
    /** The authenticator's signature counter; stays 0 for synced passkeys. */
    counter: integer("counter").notNull().default(0),
    transports: text("transports", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Synced by its provider (iCloud, Google, a password manager), so it survives the loss of the device. */
    backedUp: integer("backed_up", { mode: "boolean" })
      .notNull()
      .default(false),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [index("passkeys_user_id_idx").on(t.userId)],
);

/**
 * Bearer credentials for the mobile app, Home Assistant, MCP and other
 * integrations. Only the sha256 of the token is stored; the plaintext is shown
 * once at creation.
 */
export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: TOKEN_KINDS }).notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    /** First characters of the token, for recognising it in lists. */
    prefix: text("prefix").notNull(),
    scopes: text("scopes", { mode: "json" }).$type<Scope[]>().notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [index("api_tokens_user_id_idx").on(t.userId)],
);

export const HOUSEHOLD_ID = "household";

/** The one household; a singleton row created on first use. */
export const household = sqliteTable("household", {
  id: text("id").primaryKey().default(HOUSEHOLD_ID),
  name: text("name").notNull().default("Haushalt"),
  timezone: text("timezone").notNull(),
  currency: text("currency").notNull().default("CHF"),
  /** Date the keys were handed over (`YYYY-MM-DD`). */
  handoverDate: text("handover_date"),
  /** Validated by `householdSettingsSchema` on read and write. */
  settings: text("settings", { mode: "json" })
    .$type<Record<string, unknown>>()
    .notNull()
    .default(sql`'{}'`),
  ...timestamps,
});

export const rooms = sqliteTable("rooms", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  haAreaId: text("ha_area_id"),
  icon: text("icon"),
  sortOrder: integer("sort_order").notNull().default(0),
  notes: text("notes"),
  ...timestamps,
});

export const assets = sqliteTable(
  "assets",
  {
    id: id(),
    kind: text("kind", { enum: ASSET_KINDS }).notNull().default("device"),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    /** 10 random base32 characters for the QR code; unguessable, separate from `slug`. */
    qrSlug: text("qr_slug").notNull().unique(),
    roomId: text("room_id").references(() => rooms.id, {
      onDelete: "set null",
    }),
    /**
     * The vehicle this asset belongs to (a roof box, a child seat): an ordinary asset that is linked to
     * a vehicle. The service checks that the parent is a vehicle and that a vehicle has none; deleting
     * the vehicle leaves the asset standing, unlinked.
     */
    parentAssetId: text("parent_asset_id").references(
      (): AnySQLiteColumn => assets.id,
      { onDelete: "set null" },
    ),
    category: text("category"),
    manufacturer: text("manufacturer"),
    model: text("model"),
    serialNumber: text("serial_number"),
    /** The content of the barcode on the device or its packaging, as a scanner reads it; not unique (two of the same model). */
    barcode: text("barcode"),
    purchaseDate: text("purchase_date"),
    installedDate: text("installed_date"),
    /** How many years it is expected to last; null = what is usual for such a device (`forecast.UsualLife`). */
    expectedLifeYears: integer("expected_life_years"),
    /** What a new one is expected to cost; null = what this one cost. */
    replacementCostMinor: minor("replacement_cost_minor"),
    /** ISO 4217; set together with the amount. */
    replacementCostCurrency: text("replacement_cost_currency"),
    warrantyUntil: text("warranty_until"),
    warrantyExtendedUntil: text("warranty_extended_until"),
    /** `document`: the dates came from a linked receipt or warranty document and follow it; a manual edit switches to `manual`. */
    warrantySource: text("warranty_source", { enum: WARRANTY_SOURCES })
      .notNull()
      .default("manual"),
    showOnEmergency: integer("show_on_emergency", { mode: "boolean" })
      .notNull()
      .default(false),
    notes: text("notes"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    species: text("species"),
    light: text("light"),
    waterNotes: text("water_notes"),
    /** An attachment owned by this asset (checked by the service; attachments have no foreign keys). */
    photoAttachmentId: text("photo_attachment_id"),
    /** The record this asset mirrors in another system; opaque to the core. */
    externalSource: text("external_source"),
    externalRef: text("external_ref"),
    ...timestamps,
  },
  (t) => [
    index("assets_room_id_idx").on(t.roomId),
    index("assets_kind_idx").on(t.kind),
    index("assets_parent_asset_id_idx").on(t.parentAssetId),
    uniqueIndex("assets_external_idx").on(t.externalSource, t.externalRef),
  ],
);

/** A level of the home (usually one): the scanned rooms lie on it, see `floorPlanRooms`. */
export const floorPlans = sqliteTable("floor_plans", {
  id: id(),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
});

/**
 * The shape of a room on a plan. `geometry` is in millimetres in the shape's own system; `x`, `y` and `rotation` (degrees,
 * clockwise as seen) put it on the plan, so moving a shape takes its devices along. A room has one shape at most; a shape
 * whose room was deleted stays and can be given another room.
 */
export const floorPlanRooms = sqliteTable(
  "floor_plan_rooms",
  {
    id: id(),
    planId: text("plan_id")
      .notNull()
      .references(() => floorPlans.id, { onDelete: "cascade" }),
    roomId: text("room_id").references(() => rooms.id, {
      onDelete: "set null",
    }),
    x: integer("x").notNull(),
    y: integer("y").notNull(),
    rotation: integer("rotation").notNull().default(0),
    geometry: text("geometry", { mode: "json" })
      .$type<FloorPlanGeometry>()
      .notNull(),
    ...timestamps,
  },
  (t) => [
    index("floor_plan_rooms_plan_id_idx").on(t.planId),
    uniqueIndex("floor_plan_rooms_room_id_idx").on(t.roomId),
  ],
);

/** Where an asset stands: one place at most, in the system of the shape it stands in. */
export const floorPlanAssets = sqliteTable(
  "floor_plan_assets",
  {
    assetId: text("asset_id")
      .primaryKey()
      .references(() => assets.id, { onDelete: "cascade" }),
    planRoomId: text("plan_room_id")
      .notNull()
      .references(() => floorPlanRooms.id, { onDelete: "cascade" }),
    x: integer("x").notNull(),
    y: integer("y").notNull(),
    ...timestamps,
  },
  (t) => [index("floor_plan_assets_plan_room_id_idx").on(t.planRoomId)],
);

/** What only a vehicle has (assets of kind `vehicle`); one row per vehicle, created by the first save. */
export const vehicleDetails = sqliteTable("vehicle_details", {
  assetId: text("asset_id")
    .primaryKey()
    .references(() => assets.id, { onDelete: "cascade" }),
  plate: text("plate"),
  vin: text("vin"),
  /** The Swiss "Stammnummer". */
  registrationNumber: text("registration_number"),
  firstRegistration: text("first_registration"),
  fuelType: text("fuel_type", { enum: VEHICLE_FUEL_TYPES }),
  tireSizeSummer: text("tire_size_summer"),
  tireSizeWinter: text("tire_size_winter"),
  /** Where the vehicle is kept; a car has no room. */
  location: text("location"),
  odometerUnit: text("odometer_unit", { enum: ODOMETER_UNITS })
    .notNull()
    .default("km"),
  notes: text("notes"),
  /** The cost book the fuel fills of this vehicle go to when a fill names none; null = the default book. */
  costBookId: text("cost_book_id").references(() => costBooks.id, {
    onDelete: "set null",
  }),
  ...timestamps,
});

/**
 * The 3D model of a vehicle (at most one, replaced by the next upload): the binary glTF the household uploaded, stored
 * once by sha256 in the files directory like an attachment's file (and kept alive by this row, see `isShaReferenced`),
 * the names of its nodes (read from the file when it was uploaded, so a request need not open it) and which nodes
 * belong to which part (`VEHICLE_MODEL_PARTS`), by node name.
 */
export const vehicleModels = sqliteTable(
  "vehicle_models",
  {
    assetId: text("asset_id")
      .primaryKey()
      .references(() => assets.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    /** `ab/<sha256>` relative to the files root. */
    path: text("path").notNull(),
    size: integer("size").notNull(),
    /** The cleaned name of the uploaded file. */
    filename: text("filename").notNull(),
    nodes: text("nodes", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    partMap: text("part_map", { mode: "json" })
      .$type<Partial<Record<VehicleModelPart, string[]>>>()
      .notNull()
      .default(sql`'{}'`),
    ...timestamps,
  },
  (t) => [index("vehicle_models_sha256_idx").on(t.sha256)],
);

/**
 * Odometer readings of a vehicle, never pruned. The latest one is mirrored as the signal
 * `odometer:<asset id>` (with a sample per reading) so tasks can count on it.
 */
export const odometerReadings = sqliteTable(
  "odometer_readings",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    value: real("value").notNull(),
    source: text("source", { enum: ODOMETER_SOURCES })
      .notNull()
      .default("manual"),
    /** The record the reading came from (a completion, a service log entry, ...); one reading per record. */
    sourceId: text("source_id"),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("odometer_readings_asset_idx").on(t.assetId, sql`${t.date} desc`),
    uniqueIndex("odometer_readings_source_idx")
      .on(t.source, t.sourceId)
      .where(sql`${t.sourceId} is not null`),
  ],
);

/**
 * A set of tires of a vehicle. At most one set of a vehicle is mounted (the partial unique index);
 * sets are mounted through the mount endpoint, which writes the events below. Photos are attachments
 * of the owner type `tire_set`.
 */
export const tireSets = sqliteTable(
  "tire_sets",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    season: text("season", { enum: TIRE_SEASONS }).notNull(),
    brand: text("brand"),
    model: text("model"),
    /** For example "205/55 R16 91H". */
    size: text("size"),
    /** The DOT date code, week and year: "2423" is week 24 of 2023. */
    dot: text("dot"),
    treadDepthMm: real("tread_depth_mm"),
    treadMeasuredOn: text("tread_measured_on"),
    storageLocation: text("storage_location"),
    /** A tire hotel, for example. */
    storageContactId: text("storage_contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    mounted: integer("mounted", { mode: "boolean" }).notNull().default(false),
    purchasedOn: text("purchased_on"),
    retiredAt: integer("retired_at", { mode: "timestamp_ms" }),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [
    index("tire_sets_asset_idx").on(t.assetId),
    index("tire_sets_storage_contact_idx").on(t.storageContactId),
    uniqueIndex("tire_sets_mounted_idx")
      .on(t.assetId)
      .where(sql`${t.mounted} = 1`),
  ],
);

/** What happened to a tire set: mounted, taken off, measured. The mount and unmount events give the distance driven on it. */
export const tireSetEvents = sqliteTable(
  "tire_set_events",
  {
    id: id(),
    tireSetId: text("tire_set_id")
      .notNull()
      .references(() => tireSets.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    kind: text("kind", { enum: TIRE_EVENT_KINDS }).notNull(),
    odometer: real("odometer"),
    treadDepthMm: real("tread_depth_mm"),
    ...timestamps,
  },
  (t) => [index("tire_set_events_set_idx").on(t.tireSetId, t.date)],
);

/**
 * The fuel log (Tankbuch) of a vehicle: one row per fill-up or charge. Each one is also an odometer
 * reading (source `fuel_log`) and, when it cost something, a cost entry of the category `fuel`.
 */
export const fuelLogs = sqliteTable(
  "fuel_logs",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    odometer: real("odometer").notNull(),
    quantity: real("quantity").notNull(),
    unit: text("unit", { enum: FUEL_UNITS }).notNull().default("l"),
    amountMinor: minor("amount_minor").notNull(),
    currency: text("currency").notNull(),
    /** The tank was filled up; only a full fill closes a stretch of consumption. */
    fullTank: integer("full_tank", { mode: "boolean" }).notNull().default(true),
    /** A fill-up before this one is missing from the log: no stretch reaches back past it. */
    missedPrevious: integer("missed_previous", { mode: "boolean" })
      .notNull()
      .default(false),
    station: text("station"),
    notes: text("notes"),
    costEntryId: text("cost_entry_id").references(() => costEntries.id, {
      onDelete: "set null",
    }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("fuel_logs_asset_idx").on(t.assetId, sql`${t.date} desc`),
    index("fuel_logs_cost_entry_idx").on(t.costEntryId),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: id(),
    title: text("title").notNull(),
    descriptionMd: text("description_md").notNull().default(""),
    category: text("category", { enum: TASK_CATEGORIES })
      .notNull()
      .default("other"),
    priority: text("priority", { enum: TASK_PRIORITIES })
      .notNull()
      .default("normal"),
    effortMinutes: integer("effort_minutes"),
    /** What doing it once is expected to cost, for the forecast; the finance adapter keeps the amount of a bill here. */
    expectedCostMinor: minor("expected_cost_minor"),
    /** ISO 4217; set together with the amount. */
    expectedCostCurrency: text("expected_cost_currency"),
    assetId: text("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    roomId: text("room_id").references(() => rooms.id, {
      onDelete: "set null",
    }),
    /** Validated by the engine's `triggerSchema` on read and write. */
    trigger: text("trigger", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    assignMode: text("assign_mode", { enum: ASSIGN_MODES })
      .notNull()
      .default("none"),
    /**
     * The first of `assigneeUserIds`, kept so the foreign key and the single-assignee field of the API stay what they
     * were. Written together with the list by the tasks service; read only as the fallback when the list is empty.
     */
    assigneeUserId: text("assignee_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /**
     * Who is jointly responsible when `assignMode` is `fixed` (else empty), in the order they were given. One of them
     * completing the task completes it for all. A JSON array like `rotationOrder`; people are never deleted, and the
     * service checks that every id is a user.
     */
    assigneeUserIds: text("assignee_user_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    rotationOrder: text("rotation_order", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    rotationStrategy: text("rotation_strategy", { enum: ROTATION_STRATEGIES })
      .notNull()
      .default("alternate"),
    notifyMode: text("notify_mode", { enum: NOTIFY_MODES })
      .notNull()
      .default("assignee"),
    graceDays: integer("grace_days").notNull().default(0),
    /** Falls back to the household setting when null. */
    dueSoonDays: integer("due_soon_days"),
    /** `YYYY-MM-DD`: hidden from "due" lists while today is before it. */
    snoozedUntil: text("snoozed_until"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    source: text("source", { enum: TASK_SOURCES }).notNull().default("manual"),
    externalSource: text("external_source"),
    externalRef: text("external_ref"),
    externalUrl: text("external_url"),
    /**
     * Where the steps of the task (`task_steps`) come from: a page on the web (`url`) or a page of a
     * file in hauswart (`attachmentId`, `page`), with a `label` for people. The attachment has no
     * foreign key (it is inside the JSON); a reader checks that it still exists.
     */
    stepsSource: text("steps_source", { mode: "json" }).$type<{
      label: string | null;
      url: string | null;
      attachmentId: string | null;
      page: number | null;
    }>(),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("tasks_asset_id_idx").on(t.assetId),
    index("tasks_room_id_idx").on(t.roomId),
    index("tasks_archived_at_idx").on(t.archivedAt),
    uniqueIndex("tasks_external_idx").on(t.externalSource, t.externalRef),
  ],
);

/** The engine's last verdict per task. A cache: `evaluateAll` rebuilds it from tasks and completions. */
export const taskState = sqliteTable(
  "task_state",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => tasks.id, { onDelete: "cascade" }),
    status: text("status", { enum: DUE_STATUSES }).notNull(),
    dueDate: text("due_date"),
    dueKind: text("due_kind", { enum: DUE_KINDS }).notNull(),
    occurrenceKey: text("occurrence_key").notNull(),
    windowStart: text("window_start"),
    progressJson: text("progress_json", { mode: "json" }).$type<{
      current: number;
      target: number;
      unit?: string;
    }>(),
    estimateJson: text("estimate_json", { mode: "json" }).$type<{
      date: string;
      confidence: "low" | "medium";
    }>(),
    missedCount: integer("missed_count").notNull().default(0),
    reasonsJson: text("reasons_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** The first of `currentAssigneeUserIds`; the foreign key and what single-assignee readers see. */
    currentAssigneeUserId: text("current_assignee_user_id").references(
      () => users.id,
      { onDelete: "set null" },
    ),
    /**
     * Everyone the task is the responsibility of right now: all fixed assignees, or the one person whose turn it is in
     * a rotation, else empty. What "is it mine" asks (`json_each`, see `assignedToSql`).
     */
    currentAssigneeUserIds: text("current_assignee_user_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    counterBaseline: real("counter_baseline"),
    activeSince: integer("active_since"),
    dueSince: integer("due_since"),
    evaluatedAt: integer("evaluated_at", { mode: "timestamp_ms" }).notNull(),
    ...timestamps,
  },
  (t) => [
    index("task_state_status_idx").on(t.status),
    index("task_state_due_date_idx").on(t.dueDate),
  ],
);

export const taskCompletions = sqliteTable(
  "task_completions",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }).notNull(),
    /** `completedAt` as a date in the household time zone. */
    completedDate: text("completed_date").notNull(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    source: text("source", { enum: COMPLETION_SOURCES }).notNull(),
    kind: text("kind", { enum: COMPLETION_KINDS }).notNull().default("done"),
    counterValue: real("counter_value"),
    occurrenceKey: text("occurrence_key"),
    dueDateAtCompletion: text("due_date_at_completion"),
    note: text("note"),
    idempotencyKey: text("idempotency_key").unique(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    revokedBy: text("revoked_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("task_completions_task_idx").on(t.taskId, sql`${t.completedAt} desc`),
    index("task_completions_completed_at_idx").on(sql`${t.completedAt} desc`),
  ],
);

export const taskPreparations = sqliteTable(
  "task_preparations",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    kind: text("kind", { enum: PREPARATION_KINDS })
      .notNull()
      .default("generic"),
    /** Days before the due date the preparation becomes relevant. */
    leadDays: integer("lead_days"),
    /** Alternative lead: relevant while a signal matches (validated by `leadValueSchema`). */
    leadValue: text("lead_value", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    /** Spare parts arrive with a later milestone; no foreign key yet. */
    partId: text("part_id"),
    qty: integer("qty").notNull().default(1),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [index("task_preparations_task_id_idx").on(t.taskId)],
);

/**
 * The steps that say how to do a task, in the order they are done. Domain data shared by everybody; the
 * pictures of a step are attachments of the owner type `task_step` (no foreign key: `removeOwnedAttachments`
 * when a step or its task goes).
 */
export const taskSteps = sqliteTable(
  "task_steps",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** 0-based place in the task's list. Not unique: a reorder rewrites them one row at a time. */
    position: integer("position").notNull(),
    /** The instruction in one line. */
    title: text("title").notNull(),
    /** Plain text: detail, tips, warnings. */
    body: text("body").notNull().default(""),
    ...timestamps,
  },
  (t) => [index("task_steps_task_id_idx").on(t.taskId, t.position)],
);

export const taskPrepCompletions = sqliteTable(
  "task_prep_completions",
  {
    id: id(),
    prepId: text("prep_id")
      .notNull()
      .references(() => taskPreparations.id, { onDelete: "cascade" }),
    occurrenceKey: text("occurrence_key").notNull(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("task_prep_completions_unique").on(t.prepId, t.occurrenceKey),
  ],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: id(),
    /** Null = the whole household (read state is then shared). */
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: NOTIFICATION_KINDS }).notNull(),
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "cascade",
    }),
    dedupeKey: text("dedupe_key").notNull().unique(),
    /** Paraglide message key plus its parameters: the reader's locale renders the text. */
    titleKey: text("title_key", { enum: NOTIFICATION_TITLE_KEYS }).notNull(),
    paramsJson: text("params_json", { mode: "json" })
      .$type<Record<string, string | number>>()
      .notNull()
      .default(sql`'{}'`),
    url: text("url"),
    readAt: integer("read_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    index("notifications_user_idx").on(t.userId, t.readAt),
    index("notifications_created_at_idx").on(sql`${t.createdAt} desc`),
  ],
);

export const contacts = sqliteTable(
  "contacts",
  {
    id: id(),
    kind: text("kind", { enum: CONTACT_KINDS }).notNull().default("other"),
    name: text("name").notNull(),
    company: text("company"),
    phone: text("phone"),
    email: text("email"),
    url: text("url"),
    address: text("address"),
    notes: text("notes"),
    emergency: integer("emergency", { mode: "boolean" })
      .notNull()
      .default(false),
    guestVisible: integer("guest_visible", { mode: "boolean" })
      .notNull()
      .default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Opaque link to an external record (an adapter's id space); the core never interprets it. */
    externalSource: text("external_source"),
    externalRef: text("external_ref"),
    ...timestamps,
  },
  (t) => [
    index("contacts_kind_idx").on(t.kind),
    uniqueIndex("contacts_external_idx").on(t.externalSource, t.externalRef),
  ],
);

export const assetContacts = sqliteTable(
  "asset_contacts",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    role: text("role", { enum: ASSET_CONTACT_ROLES }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("asset_contacts_unique").on(t.assetId, t.contactId, t.role),
    index("asset_contacts_contact_id_idx").on(t.contactId),
  ],
);

export const parts = sqliteTable(
  "parts",
  {
    id: id(),
    name: text("name").notNull(),
    partNumber: text("part_number"),
    supplier: text("supplier"),
    shopUrl: text("shop_url"),
    unitPriceMinor: minor("unit_price_minor"),
    currency: text("currency").notNull().default("CHF"),
    stockCount: integer("stock_count").notNull().default(0),
    minStock: integer("min_stock").notNull().default(0),
    reorderQty: integer("reorder_qty").notNull().default(1),
    leadTimeDays: integer("lead_time_days").notNull().default(14),
    orderedAt: integer("ordered_at", { mode: "timestamp_ms" }),
    orderedQty: integer("ordered_qty").notNull().default(0),
    notes: text("notes"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [index("parts_archived_at_idx").on(t.archivedAt)],
);

export const assetParts = sqliteTable(
  "asset_parts",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    partId: text("part_id")
      .notNull()
      .references(() => parts.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("asset_parts_unique").on(t.assetId, t.partId),
    index("asset_parts_part_id_idx").on(t.partId),
  ],
);

export const taskParts = sqliteTable(
  "task_parts",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    partId: text("part_id")
      .notNull()
      .references(() => parts.id, { onDelete: "cascade" }),
    qty: integer("qty").notNull().default(1),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("task_parts_unique").on(t.taskId, t.partId),
    index("task_parts_part_id_idx").on(t.partId),
  ],
);

export const partMovements = sqliteTable(
  "part_movements",
  {
    id: id(),
    partId: text("part_id")
      .notNull()
      .references(() => parts.id, { onDelete: "cascade" }),
    delta: integer("delta").notNull(),
    reason: text("reason", { enum: PART_MOVEMENT_REASONS }).notNull(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    completionId: text("completion_id").references(() => taskCompletions.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    ...timestamps,
  },
  (t) => [
    index("part_movements_part_idx").on(t.partId, sql`${t.at} desc`),
    index("part_movements_completion_id_idx").on(t.completionId),
  ],
);

export const serviceLog = sqliteTable(
  "service_log",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    kind: text("kind", { enum: SERVICE_LOG_KINDS }).notNull(),
    title: text("title").notNull(),
    descriptionMd: text("description_md").notNull().default(""),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    completionId: text("completion_id").references(() => taskCompletions.id, {
      onDelete: "set null",
    }),
    costMinor: minor("cost_minor"),
    currency: text("currency"),
    /** Cost entries arrive with the costs milestone; no foreign key yet. */
    costEntryId: text("cost_entry_id"),
    /** The odometer when the work was done (vehicles); it also writes a reading of the vehicle. */
    odometer: real("odometer"),
    performedBy: text("performed_by"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("service_log_asset_idx").on(t.assetId, sql`${t.date} desc`),
    index("service_log_date_idx").on(sql`${t.date} desc`),
    uniqueIndex("service_log_completion_idx").on(t.completionId),
  ],
);

export const defects = sqliteTable(
  "defects",
  {
    id: id(),
    /** Stable running number, for talking about a defect ("Mangel 3"). */
    number: integer("number").notNull().unique(),
    title: text("title").notNull(),
    descriptionMd: text("description_md").notNull().default(""),
    status: text("status", { enum: DEFECT_STATUSES }).notNull().default("open"),
    severity: text("severity", { enum: DEFECT_SEVERITIES })
      .notNull()
      .default("medium"),
    roomId: text("room_id").references(() => rooms.id, {
      onDelete: "set null",
    }),
    assetId: text("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    locationDetail: text("location_detail"),
    discoveredOn: text("discovered_on").notNull(),
    reportedOn: text("reported_on"),
    responsibleContactId: text("responsible_contact_id").references(
      () => contacts.id,
      { onDelete: "set null" },
    ),
    deadlineDate: text("deadline_date"),
    deadlineSource: text("deadline_source", { enum: DEFECT_DEADLINE_SOURCES })
      .notNull()
      .default("manual"),
    fixedOn: text("fixed_on"),
    resolutionMd: text("resolution_md").notNull().default(""),
    /** Cost entries arrive with the costs milestone; no foreign key yet. */
    costEntryId: text("cost_entry_id"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("defects_status_idx").on(t.status),
    index("defects_room_id_idx").on(t.roomId),
    index("defects_asset_id_idx").on(t.assetId),
    index("defects_deadline_idx").on(t.deadlineDate),
  ],
);

export const defectEvents = sqliteTable(
  "defect_events",
  {
    id: id(),
    defectId: text("defect_id")
      .notNull()
      .references(() => defects.id, { onDelete: "cascade" }),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    type: text("type", { enum: DEFECT_EVENT_TYPES }).notNull(),
    fromStatus: text("from_status", { enum: DEFECT_STATUSES }),
    toStatus: text("to_status", { enum: DEFECT_STATUSES }),
    bodyMd: text("body_md").notNull().default(""),
    /** E.g. a linked document; opaque to the core. */
    externalRef: text("external_ref"),
    ...timestamps,
  },
  (t) => [index("defect_events_defect_idx").on(t.defectId, t.at)],
);

/**
 * An insurance policy of the household (car, contents, liability, building ...). Domain data shared
 * by everybody. The cancellation deadline is not stored: it follows from the end date, the notice
 * period and the renewal mode (`insurance/policy.ts`), so it can never be out of step with them.
 */
export const insurancePolicies = sqliteTable(
  "insurance_policies",
  {
    id: id(),
    title: text("title").notNull(),
    type: text("type", { enum: INSURANCE_TYPES }).notNull().default("other"),
    insurerContactId: text("insurer_contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    policyNumber: text("policy_number"),
    premiumMinor: integer("premium_minor").notNull().$type<Minor>(),
    /** ISO 4217; the deductible is in the same currency. */
    currency: text("currency").notNull(),
    premiumPeriod: text("premium_period", { enum: INSURANCE_PREMIUM_PERIODS })
      .notNull()
      .default("annual"),
    deductibleMinor: integer("deductible_minor").$type<Minor>(),
    startDate: text("start_date").notNull(),
    /** The last day of cover of the current term; null = open-ended. */
    endDate: text("end_date"),
    renewal: text("renewal", { enum: INSURANCE_RENEWALS })
      .notNull()
      .default("auto"),
    cancellationNoticeMonths: integer("cancellation_notice_months"),
    /** A number to call when something happens (breakdown service, claims line). */
    assistancePhone: text("assistance_phone"),
    showOnEmergency: integer("show_on_emergency", { mode: "boolean" })
      .notNull()
      .default(false),
    notes: text("notes"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    index("insurance_policies_type_idx").on(t.type),
    index("insurance_policies_archived_at_idx").on(t.archivedAt),
    index("insurance_policies_insurer_idx").on(t.insurerContactId),
  ],
);

/** What a policy covers: any number of assets, and an asset can be covered by several policies. */
export const insurancePolicyAssets = sqliteTable(
  "insurance_policy_assets",
  {
    policyId: text("policy_id")
      .notNull()
      .references(() => insurancePolicies.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.policyId, t.assetId] }),
    index("insurance_policy_assets_asset_id_idx").on(t.assetId),
  ],
);

/**
 * A small issue to mention at the next appointment ("brakes squeak"). Open until a service log
 * entry addressed it (`serviceLogId`), it was turned into a defect (`defectId`) or somebody
 * resolved it by hand. Domain data shared by everybody; the photos of the issue are attachments of
 * the owner type `asset_note`.
 */
export const assetNotes = sqliteTable(
  "asset_notes",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    status: text("status", { enum: ASSET_NOTE_STATUSES })
      .notNull()
      .default("open"),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    resolvedBy: text("resolved_by").references(() => users.id, {
      onDelete: "set null",
    }),
    /** The service log entry that addressed the issue. */
    serviceLogId: text("service_log_id").references(() => serviceLog.id, {
      onDelete: "set null",
    }),
    /** The defect the note was turned into. */
    defectId: text("defect_id").references(() => defects.id, {
      onDelete: "set null",
    }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("asset_notes_asset_status_idx").on(t.assetId, t.status),
    index("asset_notes_service_log_id_idx").on(t.serviceLogId),
    index("asset_notes_defect_id_idx").on(t.defectId),
  ],
);

/**
 * An appointment of the household ("Termin"): a service visit, an inspection, a delivery, with a
 * place and a time. Domain data shared by everybody. It may belong to a task (and the occurrence of
 * it that it is for), a device and a contact; deleting any of them only unlinks.
 *
 * A timed appointment has the instants `startsAt` < `endsAt`; an all-day one has the calendar dates
 * `startDate` <= `endDate` in the household time zone (the last day included), so it does not move
 * with the zone. The CHECK keeps the two shapes apart. `id` is stable and `updatedAt` moves with every
 * change (also of the status), which is what a calendar sync compares.
 */
export const appointments = sqliteTable(
  "appointments",
  {
    id: id(),
    title: text("title").notNull(),
    /** Plain text, no markup. */
    notes: text("notes"),
    location: text("location"),
    allDay: integer("all_day", { mode: "boolean" }).notNull().default(false),
    startsAt: integer("starts_at", { mode: "timestamp_ms" }),
    endsAt: integer("ends_at", { mode: "timestamp_ms" }),
    startDate: text("start_date"),
    endDate: text("end_date"),
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    /** The occurrence of `taskId` this is for; null = whichever the task shows when it is completed. */
    occurrenceKey: text("occurrence_key"),
    assetId: text("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    status: text("status", { enum: APPOINTMENT_STATUSES })
      .notNull()
      .default("planned"),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("appointments_task_status_idx").on(t.taskId, t.status),
    index("appointments_asset_idx").on(t.assetId),
    index("appointments_contact_idx").on(t.contactId),
    index("appointments_starts_at_idx").on(t.startsAt),
    index("appointments_start_date_idx").on(t.startDate),
    check(
      "appointments_when_check",
      sql`(${t.allDay} = 1 AND ${t.startDate} IS NOT NULL AND ${t.endDate} IS NOT NULL AND ${t.endDate} >= ${t.startDate} AND ${t.startsAt} IS NULL AND ${t.endsAt} IS NULL) OR (${t.allDay} = 0 AND ${t.startsAt} IS NOT NULL AND ${t.endsAt} IS NOT NULL AND ${t.endsAt} > ${t.startsAt} AND ${t.startDate} IS NULL AND ${t.endDate} IS NULL)`,
    ),
  ],
);

export const comments = sqliteTable(
  "comments",
  {
    id: id(),
    entityType: text("entity_type", { enum: COMMENT_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    bodyMd: text("body_md").notNull(),
    /**
     * Sanitised HTML of `bodyMd` (`docs/note-html.ts`), written with the body. Null for rows from
     * before the column existed and when the renderer was unavailable: the next read renders it.
     * Empty for a deleted comment.
     */
    bodyHtml: text("body_html"),
    editedAt: integer("edited_at", { mode: "timestamp_ms" }),
    /** Soft delete: the row stays so the thread keeps its order; the body is cleared. */
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    index("comments_entity_idx").on(t.entityType, t.entityId, t.createdAt),
  ],
);

export const assetHints = sqliteTable(
  "asset_hints",
  {
    id: id(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    bodyMd: text("body_md").notNull().default(""),
    kind: text("kind", { enum: HINT_KINDS }).notNull().default("tip"),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    guestVisible: integer("guest_visible", { mode: "boolean" })
      .notNull()
      .default(false),
    /** A recurring task created from or linked to the hint. */
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    /** Validated by `signalReactionSchema` on read and write; executed by an adapter. */
    reaction: text("reaction", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    ...timestamps,
  },
  (t) => [
    index("asset_hints_asset_idx").on(t.assetId, t.sortOrder),
    index("asset_hints_task_id_idx").on(t.taskId),
  ],
);

/** Documentation pages: markdown source plus the cached renderings (see `docs/pages.ts`). */
export const docPages = sqliteTable(
  "doc_pages",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    section: text("section", { enum: DOC_SECTIONS })
      .notNull()
      .default("general"),
    assetId: text("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    roomId: text("room_id").references(() => rooms.id, {
      onDelete: "set null",
    }),
    bodyMd: text("body_md").notNull().default(""),
    /** Cache: HTML for members, secrets included. */
    renderedHtmlMember: text("rendered_html_member").notNull().default(""),
    /** Cache: HTML for the guest link, secrets removed; contains the literal `{token}` placeholder. */
    renderedHtmlGuest: text("rendered_html_guest").notNull().default(""),
    /** Cache: plain text WITHOUT secret blocks; search and snippets read this. */
    plainText: text("plain_text").notNull().default(""),
    /** Cache: table of contents per audience (ids differ when a secret block hides a heading). */
    headingsJson: text("headings_json", { mode: "json" })
      .$type<{
        member: { level: number; text: string; id: string }[];
        guest: { level: number; text: string; id: string }[];
      }>()
      .notNull()
      .default(sql`'{"member":[],"guest":[]}'`),
    sortOrder: integer("sort_order").notNull().default(0),
    guestVisible: integer("guest_visible", { mode: "boolean" })
      .notNull()
      .default(false),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    /** Optimistic concurrency: starts at 1, +1 on every save. */
    rev: integer("rev").notNull().default(1),
    updatedBy: text("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    index("doc_pages_asset_id_idx").on(t.assetId),
    index("doc_pages_room_id_idx").on(t.roomId),
    index("doc_pages_section_idx").on(t.section),
  ],
);

/** The last 50 saved states of a page (pruned on save). Revision `rev` is the state after save `rev`. */
export const docPageRevisions = sqliteTable(
  "doc_page_revisions",
  {
    id: id(),
    pageId: text("page_id")
      .notNull()
      .references(() => docPages.id, { onDelete: "cascade" }),
    rev: integer("rev").notNull(),
    title: text("title").notNull(),
    bodyMd: text("body_md").notNull(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [uniqueIndex("doc_page_revisions_page_rev").on(t.pageId, t.rev)],
);

/**
 * Uploaded files. One row = one owner (`ownerType` + `ownerId`); the same stored file (same
 * `sha256`) can back many rows. There are no foreign keys on the owner: the owner's existence is
 * checked at upload through the owner registry (`attachments/owners.ts`) and each domain removes
 * its attachments when it deletes an owner (`removeOwnedAttachments`).
 */
export const attachments = sqliteTable(
  "attachments",
  {
    id: id(),
    sha256: text("sha256").notNull(),
    /** `ab/<sha256>` relative to the files root. */
    path: text("path").notNull(),
    thumbPath: text("thumb_path"),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    /** Sanitized upload name with an extension that matches the detected type. */
    filename: text("filename").notNull(),
    caption: text("caption"),
    guestVisible: integer("guest_visible", { mode: "boolean" })
      .notNull()
      .default(false),
    ownerType: text("owner_type", { enum: ATTACHMENT_OWNER_TYPES }).notNull(),
    ownerId: text("owner_id").notNull(),
    uploadedBy: text("uploaded_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("attachments_owner_idx").on(t.ownerType, t.ownerId),
    index("attachments_sha256_idx").on(t.sha256),
  ],
);

/**
 * A link to an external system. `userId` null = the household's connection
 * (one per kind); otherwise the person's own. The token is AES-GCM encrypted
 * and never leaves the server.
 */
export const connections = sqliteTable(
  "connections",
  {
    id: id(),
    kind: text("kind", { enum: INTEGRATION_KINDS }).notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    baseUrl: text("base_url").notNull(),
    tokenEnc: text("token_enc").notNull(),
    allowInsecureTls: integer("allow_insecure_tls", { mode: "boolean" })
      .notNull()
      .default(false),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    /** Kind-specific settings, validated by the adapter. */
    configJson: text("config_json", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'`),
    status: text("status", { enum: INTEGRATION_STATUSES })
      .notNull()
      .default("unknown"),
    /** Short machine-readable code of the last failure, never a message. */
    lastError: text("last_error"),
    lastOkAt: integer("last_ok_at", { mode: "timestamp_ms" }),
    lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("connections_kind_user_idx").on(t.kind, t.userId),
    // NULLs are distinct in a unique index, so the household's own row needs its own.
    uniqueIndex("connections_household_kind_idx")
      .on(t.kind)
      .where(sql`${t.userId} is null`),
  ],
);

/**
 * A calendar hauswart pushes items into (an events calendar of a connected system). One target per
 * remote calendar (the provider makes its id unique across connections); a connection of a household kind has household targets, one of a
 * per-person kind has targets of that person (`level` and `userId` agree, see the check).
 * `configJson` is validated by `calendarTargetConfigSchema`; `capabilitiesJson` is what the calendar
 * allowed when it was last opened; the health columns are the connection's, for the target.
 */
export const calendarTargets = sqliteTable(
  "calendar_targets",
  {
    id: id(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: CALENDAR_PROVIDERS }).notNull(),
    /** The calendar in the connected system, opaque to the core (an entity id, a collection address). */
    remoteCalendarId: text("remote_calendar_id").notNull(),
    /** The calendar's own display name as its system last reported it (every run updates it); null before the first contact. */
    remoteName: text("remote_name"),
    name: text("name").notNull(),
    level: text("level", { enum: ["household", "user"] }).notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    configJson: text("config_json", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    capabilitiesJson: text("capabilities_json", { mode: "json" }).$type<{
      create: boolean;
      update: boolean;
      delete: boolean;
      alarms: boolean;
    } | null>(),
    status: text("status", { enum: INTEGRATION_STATUSES })
      .notNull()
      .default("unknown"),
    /** Short machine-readable code of the last failure, never a message. */
    lastError: text("last_error"),
    lastOkAt: integer("last_ok_at", { mode: "timestamp_ms" }),
    /** The last attempt, successful or not; the 15-minute rhythm and the back-off count from it. */
    lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /** What the last run did, by name (`created`, `updated`, ...). */
    lastStatsJson: text("last_stats_json", { mode: "json" }).$type<Record<
      string,
      number
    > | null>(),
    ...timestamps,
  },
  (t) => [
    // One target per calendar, whoever's connection reaches it: a second one would delete the events of the first.
    uniqueIndex("calendar_targets_calendar_idx").on(
      t.provider,
      t.remoteCalendarId,
    ),
    index("calendar_targets_user_idx").on(t.userId),
    check(
      "calendar_targets_level_check",
      sql`(${t.level} = 'household' AND ${t.userId} IS NULL) OR (${t.level} = 'user' AND ${t.userId} IS NOT NULL)`,
    ),
  ],
);

/**
 * The event hauswart wrote (or decided not to write again) for one item in one target. The item is
 * the source `kind` plus its id and, for things that come round, the occurrence (`instanceKey`, ""
 * for the others). `ref` is the stable name the event carries in the calendar (its marker),
 * `remoteUid` the calendar's own id of it (null until it is known), `contentHash` what was pushed.
 */
export const calendarLinks = sqliteTable(
  "calendar_links",
  {
    id: id(),
    targetId: text("target_id")
      .notNull()
      .references(() => calendarTargets.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: CALENDAR_ITEM_KINDS }).notNull(),
    itemId: text("item_id").notNull(),
    instanceKey: text("instance_key").notNull().default(""),
    ref: text("ref").notNull(),
    remoteUid: text("remote_uid"),
    status: text("status", { enum: CALENDAR_LINK_STATUSES })
      .notNull()
      .default("synced"),
    contentHash: text("content_hash").notNull(),
    lastPushedAt: integer("last_pushed_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("calendar_links_item_idx").on(
      t.targetId,
      t.kind,
      t.itemId,
      t.instanceKey,
    ),
    index("calendar_links_ref_idx").on(t.targetId, t.ref),
  ],
);

/**
 * What one connection can see of the documents in a document provider (a cache: the provider is
 * the source of truth). `connectionId` is whose token reads it, so every person has their own
 * rows and sees only what their own account may; `ownerVisible` false = the connection asked for
 * the document and the provider did not show it (deleted, or not shared with that account).
 */
export const externalDocuments = sqliteTable(
  "external_documents",
  {
    id: id(),
    provider: text("provider", { enum: DOCUMENT_PROVIDERS }).notNull(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    externalId: integer("external_id").notNull(),
    title: text("title").notNull(),
    createdDate: text("created_date"),
    /** The provider's modification instant (ISO), for incremental sync. */
    modifiedAt: text("modified_at"),
    correspondentId: integer("correspondent_id"),
    correspondentName: text("correspondent_name"),
    tagIds: text("tag_ids", { mode: "json" })
      .$type<number[]>()
      .notNull()
      .default(sql`'[]'`),
    tagNames: text("tag_names", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    mimeType: text("mime_type"),
    pageCount: integer("page_count"),
    /** Only the configured warranty fields, as dates: `{warrantyUntil, warrantyExtendedUntil}`. */
    customFieldsJson: text("custom_fields_json", { mode: "json" })
      .$type<{
        warrantyUntil: string | null;
        warrantyExtendedUntil: string | null;
      }>()
      .notNull()
      .default(sql`'{"warrantyUntil":null,"warrantyExtendedUntil":null}'`),
    noteCount: integer("note_count").notNull().default(0),
    ownerVisible: integer("owner_visible", { mode: "boolean" })
      .notNull()
      .default(true),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("external_documents_conn_ext_idx").on(
      t.connectionId,
      t.externalId,
    ),
    index("external_documents_provider_ext_idx").on(t.provider, t.externalId),
  ],
);

/** Where a connection's sync stands: what the cache was built from and how far it has read. */
export const externalDocumentSync = sqliteTable("external_document_sync", {
  connectionId: text("connection_id")
    .primaryKey()
    .references(() => connections.id, { onDelete: "cascade" }),
  /** Address and scope the cache was built for; a change empties it and reads everything again. */
  baseUrl: text("base_url").notNull(),
  scopeHash: text("scope_hash").notNull(),
  /** Newest modification instant seen; the next sync asks for documents changed after it. */
  lastModified: text("last_modified"),
  lastFullAt: integer("last_full_at", { mode: "timestamp_ms" }),
  ...timestamps,
});

/**
 * A document of a provider linked to an entity of hauswart (generic owner like attachments, no
 * foreign keys on the owner: `AFTER DELETE` triggers remove the links of a deleted owner).
 * `connectionId` is the connection of the person who made the link (the one whose account read
 * the document then); other people read it through their own connection or see it as not shared.
 */
export const documentLinks = sqliteTable(
  "document_links",
  {
    id: id(),
    provider: text("provider", { enum: DOCUMENT_PROVIDERS }).notNull(),
    externalId: integer("external_id").notNull(),
    connectionId: text("connection_id").references(() => connections.id, {
      onDelete: "set null",
    }),
    ownerType: text("owner_type", {
      enum: DOCUMENT_LINK_OWNER_TYPES,
    }).notNull(),
    ownerId: text("owner_id").notNull(),
    role: text("role", { enum: DOCUMENT_LINK_ROLES }).notNull(),
    label: text("label"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("document_links_unique").on(
      t.provider,
      t.externalId,
      t.ownerType,
      t.ownerId,
      t.role,
    ),
    index("document_links_owner_idx").on(t.ownerType, t.ownerId),
    index("document_links_doc_idx").on(t.provider, t.externalId),
  ],
);

/** A hauswart attachment being pushed into a document provider (a job the person polls). */
export const documentUploads = sqliteTable(
  "document_uploads",
  {
    id: id(),
    provider: text("provider", { enum: DOCUMENT_PROVIDERS }).notNull(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The attachment pushed; no foreign key, it may be deleted while the job runs. */
    attachmentId: text("attachment_id").notNull(),
    ownerType: text("owner_type", {
      enum: DOCUMENT_LINK_OWNER_TYPES,
    }).notNull(),
    ownerId: text("owner_id").notNull(),
    role: text("role", { enum: DOCUMENT_LINK_ROLES }).notNull(),
    label: text("label"),
    title: text("title").notNull(),
    status: text("status", { enum: DOCUMENT_UPLOAD_STATUSES })
      .notNull()
      .default("queued"),
    /** The provider's consumption task, once the file was handed over. */
    taskId: text("task_id"),
    externalId: integer("external_id"),
    linkId: text("link_id"),
    /** The provider already held this file: the job linked the existing document. */
    duplicate: integer("duplicate", { mode: "boolean" })
      .notNull()
      .default(false),
    /** Short machine-readable code of the failure, never a message. */
    errorCode: text("error_code"),
    /** The document exists but a follow-up step failed (`permissions_failed`). */
    warning: text("warning"),
    ...timestamps,
  },
  (t) => [
    index("document_uploads_user_idx").on(t.userId),
    index("document_uploads_attachment_idx").on(t.connectionId, t.attachmentId),
    index("document_uploads_status_idx").on(t.status),
  ],
);

/** The latest reading of an external value, keyed by its opaque id (for example an entity id). */
export const signals = sqliteTable("signals", {
  key: text("key").primaryKey(),
  numeric: real("numeric"),
  text: text("text"),
  unit: text("unit"),
  /** When the value last changed at the source. */
  changedAt: integer("changed_at", { mode: "timestamp_ms" }).notNull(),
  /** When this application last read it. */
  seenAt: integer("seen_at", { mode: "timestamp_ms" }).notNull(),
  source: text("source").notNull(),
});

/** Numeric history of a signal: written when it changes and at least every six hours; pruned after a year. */
export const signalSamples = sqliteTable(
  "signal_samples",
  {
    key: text("key").notNull(),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    value: real("value").notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.at] })],
);

/** Dates of calendar events an external calendar announced, per subscription key. */
export const externalDates = sqliteTable(
  "external_dates",
  {
    key: text("key").notNull(),
    date: text("date").notNull(),
    title: text("title").notNull().default(""),
  },
  (t) => [primaryKey({ columns: [t.key, t.date, t.title] })],
);

export const REACTION_STATUSES = ["pending", "sent", "cancelled"] as const;

/** Hint reactions waiting for their delay to pass; persisted so a restart loses none. */
export const pendingReactions = sqliteTable(
  "pending_reactions",
  {
    id: id(),
    hintId: text("hint_id")
      .notNull()
      .references(() => assetHints.id, { onDelete: "cascade" }),
    entityId: text("entity_id").notNull(),
    /** `<entityId>:<changedAt>`: one reaction per hint and transition. */
    transitionKey: text("transition_key").notNull(),
    fireAt: integer("fire_at", { mode: "timestamp_ms" }).notNull(),
    status: text("status", { enum: REACTION_STATUSES })
      .notNull()
      .default("pending"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("pending_reactions_transition_idx").on(
      t.hintId,
      t.transitionKey,
    ),
    index("pending_reactions_due_idx").on(t.status, t.fireAt),
  ],
);

/** One attempt to reach one recipient through one channel; carries the one-time action token (hash only). */
export const notificationDeliveries = sqliteTable(
  "notification_deliveries",
  {
    id: id(),
    notificationId: text("notification_id")
      .notNull()
      .references(() => notifications.id, { onDelete: "cascade" }),
    /** The person this delivery is for. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    /** What the channel addressed (a notify service name); empty while deferred. */
    target: text("target").notNull().default(""),
    status: text("status", { enum: DELIVERY_STATUSES }).notNull(),
    errorCode: text("error_code"),
    attempts: integer("attempts").notNull().default(1),
    /** The task occurrence the notification was about; an action only settles that one. */
    occurrenceKey: text("occurrence_key"),
    /** Last attempt. */
    sentAt: integer("sent_at", { mode: "timestamp_ms" }).notNull(),
    actionTokenHash: text("action_token_hash"),
    actionExpiresAt: integer("action_expires_at", { mode: "timestamp_ms" }),
    actionUsedAt: integer("action_used_at", { mode: "timestamp_ms" }),
    /** The completion the token produced, so a repeated tap can answer with it. */
    actionCompletionId: text("action_completion_id"),
    ...timestamps,
  },
  (t) => [
    index("notification_deliveries_notification_idx").on(t.notificationId),
    index("notification_deliveries_token_idx").on(t.actionTokenHash),
    index("notification_deliveries_status_idx").on(t.status, t.sentAt),
  ],
);

export const IDEMPOTENCY_KEY_STATES = ["pending", "done"] as const;
export type IdempotencyKeyState = (typeof IDEMPOTENCY_KEY_STATES)[number];

/**
 * The `Idempotency-Key` header of a state-changing request, per person: what the key stood for (the operation and a digest of
 * the request) and, once the request was carried out, the answer to repeat. A `pending` row is a request that is being
 * carried out (or crashed doing so); `done` holds the status and the JSON body of the answer. Pruned after 90 days.
 */
export const idempotencyKeys = sqliteTable(
  "idempotency_keys",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    operation: text("operation").notNull(),
    requestDigest: text("request_digest").notNull(),
    state: text("state", { enum: IDEMPOTENCY_KEY_STATES })
      .notNull()
      .default("pending"),
    status: integer("status"),
    response: text("response"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("idempotency_keys_user_key_idx").on(t.userId, t.key),
    index("idempotency_keys_created_at_idx").on(t.createdAt),
  ],
);

/** Where a person wants outward notifications to go (one row per phone or speaker). */
export const notificationTargets = sqliteTable(
  "notification_targets",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: NOTIFICATION_TARGET_CHANNELS }).notNull(),
    /** For `ha_notify`: the notify service name, e.g. `mobile_app_example_phone`. */
    target: text("target").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("notification_targets_unique").on(
      t.userId,
      t.channel,
      t.target,
    ),
  ],
);

export const notificationPrefs = sqliteTable("notification_prefs", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  pushEnabled: integer("push_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  /** `HH:MM` in the household time zone; both null = no quiet hours. */
  quietStart: text("quiet_start"),
  quietEnd: text("quiet_end"),
  pushStages: text("push_stages", { mode: "json" }).$type<string[]>().notNull(),
  ...timestamps,
});

/**
 * Browsers and installed web apps that receive web push, one row per device a person switched it on for. The row goes with
 * the session it was made or last renewed in, so a device that is signed out gets nothing more; a session that only ran
 * out is kept while a row points at it (`auth/sessions.ts`), so reminders do not end because nobody opened the app.
 */
export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** The address at the browser's push service. */
    endpoint: text("endpoint").notNull().unique(),
    /** The browser's public key and authentication secret (base64url): what the payload is encrypted for. */
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** The address of this app as the browser knows it, for the links in the notifications. */
    origin: text("origin").notNull(),
    /** "Chrome, Android", made by the browser. */
    label: text("label").notNull(),
    lastSentAt: integer("last_sent_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    index("push_subscriptions_user_id_idx").on(t.userId),
    index("push_subscriptions_session_id_idx").on(t.sessionId),
  ],
);

/**
 * iPhones that receive push in the native app, one row per signed-in app. The row belongs to the device token the app signed
 * in with: a token that was revoked or has ended gets nothing (`internal/push/phones.go`), and the row goes with it.
 */
export const pushAppDevices = sqliteTable(
  "push_app_devices",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenId: text("token_id")
      .notNull()
      .unique()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    /** The phone's address at Apple (hex). Null once Apple said it is no longer valid, until the app sends its new one. */
    deviceToken: text("device_token").unique(),
    environment: text("environment", { enum: APNS_ENVIRONMENTS }).notNull(),
    /** The app plans reminders for due tasks on the phone, so those stages are not sent. */
    remindsItself: integer("reminds_itself", { mode: "boolean" }).notNull(),
    lastSentAt: integer("last_sent_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [index("push_app_devices_user_id_idx").on(t.userId)],
);

/**
 * Calendar subscription addresses (`/api/public/cal/<token>.ics`). The token's sha256 finds the
 * feed; `tokenEnc` (AES-GCM) lets the owner see the address again. A revoked feed keeps its row
 * (and its hash, so the address stays dead) until the purge removes it.
 */
export const icalFeeds = sqliteTable(
  "ical_feeds",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    tokenEnc: text("token_enc").notNull(),
    scope: text("scope", { enum: FEED_SCOPES }).notNull().default("mine"),
    includeEstimated: integer("include_estimated", { mode: "boolean" })
      .notNull()
      .default(false),
    includePreparations: integer("include_preparations", { mode: "boolean" })
      .notNull()
      .default(true),
    includeDefects: integer("include_defects", { mode: "boolean" })
      .notNull()
      .default(true),
    includeWarranties: integer("include_warranties", { mode: "boolean" })
      .notNull()
      .default(true),
    /** `HH:MM` in the household time zone; null = no alarm. */
    alarmTime: text("alarm_time"),
    /** Days before the event the alarm rings (0 = the day itself, 1 = the evening before). */
    alarmDaysBefore: integer("alarm_days_before").notNull().default(0),
    locale: text("locale", { enum: USER_LOCALES }).notNull().default("de"),
    lastFetchedAt: integer("last_fetched_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [index("ical_feeds_user_id_idx").on(t.userId)],
);

/**
 * Links for guests (house sitters, neighbours): `/g/<token>`. Only the token's sha256 is stored;
 * the address is shown once. `sectionsJson` is `{sections, pageIds}` (see `share/guest-links.ts`).
 */
export const guestLinks = sqliteTable(
  "guest_links",
  {
    id: id(),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    label: text("label").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    startsAt: integer("starts_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    /** Argon2 hash of the 4 to 8 digit PIN; null = no PIN. */
    pinHash: text("pin_hash"),
    /** Consecutive wrong PINs; the link closes at `MAX_PIN_FAILURES` until the PIN is set again. */
    pinFailures: integer("pin_failures").notNull().default(0),
    includeSecrets: integer("include_secrets", { mode: "boolean" })
      .notNull()
      .default(false),
    sectionsJson: text("sections_json", { mode: "json" })
      .$type<{
        sections: (typeof GUEST_SECTIONS)[number][];
        pageIds: string[];
      }>()
      .notNull(),
    locale: text("locale", { enum: USER_LOCALES }).notNull().default("de"),
    lastViewedAt: integer("last_viewed_at", { mode: "timestamp_ms" }),
    viewCount: integer("view_count").notNull().default(0),
    ...timestamps,
  },
  (t) => [index("guest_links_expires_at_idx").on(t.expiresAt)],
);

/**
 * A ledger the household books into: the apartment, the groceries, the car, a trip. Every cost entry belongs to exactly
 * one. Domain data shared by the whole household. A book with entries or payments is never deleted, only archived
 * (`archivedAt`: closed to new entries, still counted in the balances). Migration `0026` creates "Wohnung" (tax
 * relevant), "Haushalt" and "Auto" and puts every earlier entry into "Wohnung".
 */
export const costBooks = sqliteTable(
  "cost_books",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** A key the client maps to an icon; null for none. */
    icon: text("icon"),
    /** The split of an entry that names none. */
    defaultSplitMode: text("default_split_mode", {
      enum: COST_BOOK_SPLIT_MODES,
    })
      .notNull()
      .default("ownership"),
    /** Whether the tax class (`deductible`) of its entries means anything; false for everyday books. */
    taxRelevant: integer("tax_relevant", { mode: "boolean" })
      .notNull()
      .default(false),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    sortOrder: integer("sort_order").notNull().default(0),
    /**
     * The book an entry without `bookId` goes to. Exactly one book that is not archived has it (kept by the service:
     * setting it elsewhere clears it here, archiving or deleting the default hands it to the first book that is
     * still open; the partial unique index allows no second one). Reordering books never moves it.
     */
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("cost_books_slug_idx").on(t.slug),
    uniqueIndex("cost_books_name_idx").on(sql`lower(${t.name})`),
    index("cost_books_sort_idx").on(t.archivedAt, t.sortOrder),
    uniqueIndex("cost_books_default_idx")
      .on(t.isDefault)
      .where(sql`${t.isDefault} = 1`),
  ],
);

/**
 * One money movement of the apartment: an expense (positive) or a refund
 * (negative), in minor units. Domain data shared by the whole household. An entry that came
 * from a finance provider keeps an opaque reference to it (`providerRef`) so
 * a transaction can never be booked twice.
 */
export const costEntries = sqliteTable(
  "cost_entries",
  {
    id: id(),
    /** The book the entry belongs to; restricted, so a book with entries cannot be deleted. */
    bookId: text("book_id")
      .notNull()
      .references(() => costBooks.id, { onDelete: "restrict" }),
    date: text("date").notNull(),
    title: text("title").notNull(),
    amountMinor: integer("amount_minor").notNull().$type<Minor>(),
    currency: text("currency").notNull(),
    category: text("category", { enum: COST_CATEGORIES }).notNull(),
    assetId: text("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    roomId: text("room_id").references(() => rooms.id, {
      onDelete: "set null",
    }),
    defectId: text("defect_id").references(() => defects.id, {
      onDelete: "set null",
    }),
    serviceLogId: text("service_log_id").references(() => serviceLog.id, {
      onDelete: "set null",
    }),
    payee: text("payee"),
    notes: text("notes"),
    paidByUserId: text("paid_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    splitMode: text("split_mode", { enum: COST_SPLIT_MODES })
      .notNull()
      .default("ownership"),
    /** False for what builds equity (a mortgage repayment): kept out of the expense totals. */
    countsAsExpense: integer("counts_as_expense", { mode: "boolean" })
      .notNull()
      .default(true),
    deductible: text("deductible", { enum: COST_DEDUCTIBLE })
      .notNull()
      .default("unknown"),
    source: text("source", { enum: COST_SOURCES }).notNull().default("manual"),
    /** The connection the entry was booked from; cleared when it is removed. */
    providerConnectionId: text("provider_connection_id").references(
      () => connections.id,
      { onDelete: "set null" },
    ),
    providerRef: text("provider_ref"),
    providerUrl: text("provider_url"),
    /** The back-link written to the provider; null until it was written. */
    providerLinkId: text("provider_link_id"),
    /** Set when the back-link is up to date with the entry; null (or older than the entry) means to be written. */
    linkSyncedAt: integer("link_synced_at", { mode: "timestamp_ms" }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Booked on the strength of a receipt somebody else read: a person should look at it once. */
    reviewNeeded: integer("review_needed", { mode: "boolean" })
      .notNull()
      .default(false),
    reviewedAt: integer("reviewed_at", { mode: "timestamp_ms" }),
    reviewedByUserId: text("reviewed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Chosen by the caller so a retried request returns the first entry instead of booking a second; unique per creator. */
    idempotencyKey: text("idempotency_key"),
    /** The receipt task the entry was booked for, recorded in the transaction that booked it; cleared when the task goes. */
    aiTaskId: text("ai_task_id").references(() => aiTasks.id, {
      onDelete: "set null",
    }),
    /** The recurring cost that booked the entry, with the occurrence it stands for; the pair is unique, so a run books each occurrence once. */
    recurrenceId: text("recurrence_id").references(() => costRecurrences.id, {
      onDelete: "set null",
    }),
    recurrenceDate: text("recurrence_date"),
    /**
     * The rate the amount was converted with, as it was entered (household units per 1 unit of `currency`, "0.9432"); null
     * without a conversion. Frozen with `baseAmountMinor`: a later rate never rewrites it.
     */
    exchangeRate: text("exchange_rate"),
    /** What the entry came to in `baseCurrency` (the household's at the time), signed like `amountMinor`; null without a conversion. */
    baseAmountMinor: integer("base_amount_minor").$type<Minor>(),
    baseCurrency: text("base_currency"),
    ...timestamps,
  },
  (t) => [
    index("cost_entries_date_idx").on(sql`${t.date} desc`),
    uniqueIndex("cost_entries_recurrence_idx")
      .on(t.recurrenceId, t.recurrenceDate)
      .where(sql`${t.recurrenceId} is not null`),
    index("cost_entries_review_idx")
      .on(t.reviewNeeded)
      .where(sql`${t.reviewNeeded} = 1`),
    uniqueIndex("cost_entries_idempotency_idx")
      .on(t.createdBy, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    index("cost_entries_ai_task_idx")
      .on(t.aiTaskId)
      .where(sql`${t.aiTaskId} is not null`),
    index("cost_entries_book_id_idx").on(t.bookId),
    index("cost_entries_category_idx").on(t.category),
    index("cost_entries_asset_id_idx").on(t.assetId),
    index("cost_entries_room_id_idx").on(t.roomId),
    index("cost_entries_defect_id_idx").on(t.defectId),
    index("cost_entries_service_log_id_idx").on(t.serviceLogId),
    index("cost_entries_paid_by_idx").on(t.paidByUserId),
    uniqueIndex("cost_entries_provider_idx")
      .on(t.providerConnectionId, t.providerRef)
      .where(
        sql`${t.providerConnectionId} is not null and ${t.providerRef} is not null`,
      ),
  ],
);

/** A label on cost entries ("holiday", "tax return"); names are unique without regard to case. Domain data shared by the household. */
export const costTags = sqliteTable(
  "cost_tags",
  {
    id: id(),
    name: text("name").notNull(),
    color: text("color", { enum: COST_TAG_COLORS }).notNull().default("gray"),
    ...timestamps,
  },
  (t) => [uniqueIndex("cost_tags_name_idx").on(sql`lower(${t.name})`)],
);

/** Which tags an entry carries; gone with the entry or the tag. */
export const costEntryTags = sqliteTable(
  "cost_entry_tags",
  {
    entryId: text("entry_id")
      .notNull()
      .references(() => costEntries.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => costTags.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.entryId, t.tagId] }),
    index("cost_entry_tags_tag_id_idx").on(t.tagId),
  ],
);

/**
 * What the household wants to spend in a book, a category or both, per calendar month or year. Compared with the
 * expense entries of the period in `currency` (the household currency when it was set). Deleted with its book.
 */
export const costBudgets = sqliteTable(
  "cost_budgets",
  {
    id: id(),
    bookId: text("book_id").references(() => costBooks.id, {
      onDelete: "cascade",
    }),
    category: text("category", { enum: COST_CATEGORIES }),
    period: text("period", { enum: COST_BUDGET_PERIODS }).notNull(),
    amountMinor: integer("amount_minor").notNull().$type<Minor>(),
    currency: text("currency").notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    ...timestamps,
  },
  (t) => [
    // One budget per book, category and period; a missing book or category is its own kind, hence three indexes.
    uniqueIndex("cost_budgets_book_category_idx")
      .on(t.bookId, t.category, t.period)
      .where(sql`${t.bookId} is not null and ${t.category} is not null`),
    uniqueIndex("cost_budgets_book_idx")
      .on(t.bookId, t.period)
      .where(sql`${t.category} is null`),
    uniqueIndex("cost_budgets_category_idx")
      .on(t.category, t.period)
      .where(sql`${t.bookId} is null`),
    index("cost_budgets_book_id_idx").on(t.bookId),
    check(
      "cost_budgets_scope",
      sql`${t.bookId} is not null or ${t.category} is not null`,
    ),
    check("cost_budgets_amount_positive", sql`${t.amountMinor} > 0`),
  ],
);

/**
 * A cost that repeats ("rent on the 1st", "insurance every quarter"): the template of the entries the scheduler books
 * when an occurrence falls due. The split is worked out when an entry is booked (`sharesJson` for a custom split,
 * `participantIdsJson` for an equal one among some people), so a changed ownership share applies to later entries only.
 * Domain data shared by the household.
 */
export const costRecurrences = sqliteTable(
  "cost_recurrences",
  {
    id: id(),
    bookId: text("book_id")
      .notNull()
      .references(() => costBooks.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    amountMinor: integer("amount_minor").notNull().$type<Minor>(),
    currency: text("currency").notNull(),
    category: text("category", { enum: COST_CATEGORIES }).notNull(),
    assetId: text("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    roomId: text("room_id").references(() => rooms.id, {
      onDelete: "set null",
    }),
    payee: text("payee"),
    notes: text("notes"),
    paidByUserId: text("paid_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    splitMode: text("split_mode", { enum: COST_SPLIT_MODES })
      .notNull()
      .default("ownership"),
    sharesJson: text("shares_json", { mode: "json" }).$type<
      { userId: string; shareBps: number }[] | null
    >(),
    participantIdsJson: text("participant_ids_json", {
      mode: "json",
    }).$type<string[] | null>(),
    tagIdsJson: text("tag_ids_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    countsAsExpense: integer("counts_as_expense", { mode: "boolean" })
      .notNull()
      .default(true),
    deductible: text("deductible", { enum: COST_DEDUCTIBLE })
      .notNull()
      .default("unknown"),
    frequency: text("frequency", {
      enum: COST_RECURRENCE_FREQUENCIES,
    }).notNull(),
    /** Every n-th month, quarter or year. */
    interval: integer("interval").notNull().default(1),
    /** The day of the month an occurrence falls on; clamped to the end of a shorter month. */
    dayOfMonth: integer("day_of_month").notNull(),
    startDate: text("start_date").notNull(),
    endDate: text("end_date"),
    /** The next occurrence to book; null once the series is over. Moves only when an occurrence was booked or the rule changed. */
    nextDate: text("next_date"),
    /** The newest occurrence booked, which the next one follows whatever the rule says now. */
    lastOccurrenceDate: text("last_occurrence_date"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    /** Why the last attempt to book failed; null while it works. */
    lastError: text("last_error", { enum: COST_RECURRENCE_ERRORS }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [
    index("cost_recurrences_due_idx")
      .on(t.nextDate)
      .where(sql`${t.active} = 1 and ${t.nextDate} is not null`),
    index("cost_recurrences_book_id_idx").on(t.bookId),
    check(
      "cost_recurrences_day",
      sql`${t.dayOfMonth} >= 1 and ${t.dayOfMonth} <= 31`,
    ),
    check(
      "cost_recurrences_interval",
      sql`${t.interval} >= 1 and ${t.interval} <= 12`,
    ),
  ],
);

/**
 * What the household decided about a line of the cost forecast: `exclude` leaves it out of the totals, `include` counts one
 * the server took for the same payment as another. The forecast itself is never stored. `ref` is the id of the record
 * behind the line, or for a payment found in the booked entries (`history`) a hash of what those have in common.
 */
export const costForecastChoices = sqliteTable(
  "cost_forecast_choices",
  {
    id: id(),
    source: text("source", { enum: COST_FORECAST_SOURCES }).notNull(),
    ref: text("ref").notNull(),
    choice: text("choice", { enum: COST_FORECAST_CHOICES }).notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("cost_forecast_choices_ref_idx").on(t.source, t.ref)],
);

/**
 * The people of a cost book that is a group book (a trip, a gift): household members who take part and people outside the
 * household, who have a name and no account. A book without rows is an ordinary book where every household member takes
 * part. Exactly one of `userId` (a member) and `name` (an outside person) is set. Money rows (`cost_entry_shares`,
 * `cost_entry_payers`, `settlements`) point at the row of an outside person (`participant_id`); a member is always
 * referenced by `user_id`, so a household member is the same person in every book. Domain data shared by the household.
 */
export const costBookParticipants = sqliteTable(
  "cost_book_participants",
  {
    id: id(),
    bookId: text("book_id")
      .notNull()
      .references(() => costBooks.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name"),
    /** Archived people take no new entries; what they bore, paid or settled still counts. */
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index("cost_book_participants_book_idx").on(t.bookId, t.sortOrder),
    uniqueIndex("cost_book_participants_user_idx")
      .on(t.bookId, t.userId)
      .where(sql`${t.userId} is not null`),
    uniqueIndex("cost_book_participants_name_idx")
      .on(t.bookId, sql`lower(${t.name})`)
      .where(sql`${t.name} is not null`),
    index("cost_book_participants_user_id_idx").on(t.userId),
    check(
      "cost_book_participants_one_kind",
      sql`(${t.userId} is null) <> (${t.name} is null)`,
    ),
    check(
      "cost_book_participants_name_length",
      sql`${t.name} is null or length(${t.name}) between 1 and 60`,
    ),
  ],
);

/**
 * Each person's share of an entry in basis points (sum 10000), frozen when the entry is split, so later ownership changes
 * never rewrite history. A custom split entered as amounts also keeps each person's exact part in `share_minor` (a
 * magnitude in minor units of the entry's currency, the rows adding up to the absolute amount); it is null for every other
 * split and is cleared when the amount changes. The person is a household member (`user_id`) or, in a group book, an
 * outside person (`participant_id`): exactly one.
 */
export const costEntryShares = sqliteTable(
  "cost_entry_shares",
  {
    entryId: text("entry_id")
      .notNull()
      .references(() => costEntries.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    participantId: text("participant_id").references(
      () => costBookParticipants.id,
      { onDelete: "restrict" },
    ),
    shareBps: integer("share_bps").notNull(),
    shareMinor: integer("share_minor").$type<Minor>(),
  },
  (t) => [
    uniqueIndex("cost_entry_shares_entry_user_idx")
      .on(t.entryId, t.userId)
      .where(sql`${t.userId} is not null`),
    uniqueIndex("cost_entry_shares_entry_participant_idx")
      .on(t.entryId, t.participantId)
      .where(sql`${t.participantId} is not null`),
    // The two unique indexes above are partial, so SQLite cannot answer `where entry_id = ?` (reading an entry's shares, the
    // cascade of deleting an entry) from them: without this one it scans the table.
    index("cost_entry_shares_entry_id_idx").on(t.entryId),
    index("cost_entry_shares_user_id_idx").on(t.userId),
    index("cost_entry_shares_participant_id_idx").on(t.participantId),
    check(
      "cost_entry_shares_one_person",
      sql`(${t.userId} is null) <> (${t.participantId} is null)`,
    ),
  ],
);

/**
 * Who paid an entry when it was not one household member alone: several payers, or an outside person of a group book. Each
 * row is what that person paid, a positive magnitude in minor units of the entry's currency; the rows add up to the
 * absolute amount of the entry. An entry paid by one household member has no rows here: `cost_entries.paid_by_user_id` says
 * it (and with rows it is the member who paid most, or null when no member did, so older readers still see a payer).
 */
export const costEntryPayers = sqliteTable(
  "cost_entry_payers",
  {
    entryId: text("entry_id")
      .notNull()
      .references(() => costEntries.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    participantId: text("participant_id").references(
      () => costBookParticipants.id,
      { onDelete: "restrict" },
    ),
    amountMinor: integer("amount_minor").notNull().$type<Minor>(),
  },
  (t) => [
    uniqueIndex("cost_entry_payers_entry_user_idx")
      .on(t.entryId, t.userId)
      .where(sql`${t.userId} is not null`),
    uniqueIndex("cost_entry_payers_entry_participant_idx")
      .on(t.entryId, t.participantId)
      .where(sql`${t.participantId} is not null`),
    index("cost_entry_payers_entry_id_idx").on(t.entryId),
    index("cost_entry_payers_user_id_idx").on(t.userId),
    index("cost_entry_payers_participant_id_idx").on(t.participantId),
    check("cost_entry_payers_amount_positive", sql`${t.amountMinor} > 0`),
    check(
      "cost_entry_payers_one_person",
      sql`(${t.userId} is null) <> (${t.participantId} is null)`,
    ),
  ],
);

/**
 * A payment between two people that squares what they owe each other ("Ben paid Anna 50"). Not a cost: it is in no
 * expense total, it only moves the balances. `bookId` null settles across all books. Each side is a household member
 * (`*_user_id`) or an outside person of a group book (`*_participant_id`), exactly one; a payment that names an outside
 * person names the book. Domain data shared by the household.
 */
export const settlements = sqliteTable(
  "settlements",
  {
    id: id(),
    bookId: text("book_id").references(() => costBooks.id, {
      onDelete: "restrict",
    }),
    /** Who handed the money over. */
    fromUserId: text("from_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    fromParticipantId: text("from_participant_id").references(
      () => costBookParticipants.id,
      { onDelete: "restrict" },
    ),
    /** Who received it. */
    toUserId: text("to_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    toParticipantId: text("to_participant_id").references(
      () => costBookParticipants.id,
      { onDelete: "restrict" },
    ),
    amountMinor: integer("amount_minor").notNull().$type<Minor>(),
    currency: text("currency").notNull(),
    /** The rate the payment was converted with, as entered; null without a conversion (see `cost_entries`). */
    exchangeRate: text("exchange_rate"),
    /** What the payment came to in `baseCurrency`, positive; null without a conversion. */
    baseAmountMinor: integer("base_amount_minor").$type<Minor>(),
    baseCurrency: text("base_currency"),
    date: text("date").notNull(),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Chosen by the caller so a retried request returns the first payment instead of recording a second; unique per creator. */
    idempotencyKey: text("idempotency_key"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("settlements_idempotency_idx")
      .on(t.createdBy, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    index("settlements_date_idx").on(sql`${t.date} desc`),
    index("settlements_book_id_idx").on(t.bookId),
    index("settlements_from_user_idx").on(t.fromUserId),
    index("settlements_to_user_idx").on(t.toUserId),
    index("settlements_from_participant_idx").on(t.fromParticipantId),
    index("settlements_to_participant_idx").on(t.toParticipantId),
    check("settlements_amount_positive", sql`${t.amountMinor} > 0`),
    check(
      "settlements_one_from",
      sql`(${t.fromUserId} is null) <> (${t.fromParticipantId} is null)`,
    ),
    check(
      "settlements_one_to",
      sql`(${t.toUserId} is null) <> (${t.toParticipantId} is null)`,
    ),
    check(
      "settlements_two_people",
      sql`coalesce(${t.fromUserId}, ${t.fromParticipantId}) <> coalesce(${t.toUserId}, ${t.toParticipantId})`,
    ),
    check(
      "settlements_outside_in_a_book",
      sql`(${t.fromParticipantId} is null and ${t.toParticipantId} is null) or ${t.bookId} is not null`,
    ),
  ],
);

/**
 * What a finance provider offers one person: a cost entry, an asset or a bill
 * task, waiting for their decision. Private to `userId`: no other member ever
 * sees a row, whatever it contains. A dismissed row stays so the same item is
 * never offered again.
 */
export const financeSuggestions = sqliteTable(
  "finance_suggestions",
  {
    id: id(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: FINANCE_SUGGESTION_KINDS }).notNull(),
    providerRef: text("provider_ref").notNull(),
    payloadJson: text("payload_json", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    /** Opaque provider ids of the bills this item settles; used to book a payment only once. */
    billRefsJson: text("bill_refs_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    status: text("status", { enum: FINANCE_SUGGESTION_STATUSES })
      .notNull()
      .default("pending"),
    acceptedEntityId: text("accepted_entity_id"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("finance_suggestions_ref_idx").on(
      t.connectionId,
      t.kind,
      t.providerRef,
    ),
    index("finance_suggestions_user_idx").on(t.userId, t.status, t.kind),
  ],
);

/** Where a provider sync stopped, per connection. */
export const financeSyncState = sqliteTable("finance_sync_state", {
  connectionId: text("connection_id")
    .primaryKey()
    .references(() => connections.id, { onDelete: "cascade" }),
  /** Newest `updatedAt` of a transaction already seen (ISO 8601). */
  transactionsSince: text("transactions_since"),
  /** Newest `updatedAt` of a paid bill already seen (ISO 8601). */
  billsSince: text("bills_since"),
  /** What each cursor was taken for (categories, start date): another scope starts over, duplicates are caught by the unique references. */
  transactionsScope: text("transactions_scope"),
  billsScope: text("bills_scope"),
  lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
  ...timestamps,
});

/** A back-link to remove from the provider after its cost entry was deleted; retried until it works. */
export const costLinkRemovals = sqliteTable(
  "cost_link_removals",
  {
    id: id(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    linkId: text("link_id").notNull(),
    ...timestamps,
  },
  (t) => [index("cost_link_removals_connection_idx").on(t.connectionId)],
);

/** What processing a task produced; kept as the caller reported it (the entries may have been deleted since). */
export interface AiTaskResult {
  createdCostIds: string[];
  createdFuelLogIds: string[];
  /** What the processor wants a person to know (what it was unsure of). */
  note: string | null;
}

/**
 * The work queue: a receipt (later an invoice, a policy) somebody uploaded for an assistant to read, with the entries
 * it was turned into. Domain data shared by the household (every member sees every task); the uploader is the default
 * payer of what is booked from it. The file is an attachment (owner type `ai_task` while the task is open; on
 * completion it moves to the first cost entry created and the others get a copy, so `attachmentId` keeps pointing at it).
 */
export const aiTasks = sqliteTable(
  "ai_tasks",
  {
    id: id(),
    kind: text("kind", { enum: AI_TASK_KINDS }).notNull(),
    status: text("status", { enum: AI_TASK_STATUSES })
      .notNull()
      .default("pending"),
    /** The uploader's own words about the receipt. */
    note: text("note"),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    attachmentId: text("attachment_id").references(() => attachments.id, {
      onDelete: "set null",
    }),
    /** Hints from the uploader; the processor may book elsewhere. */
    bookId: text("book_id").references(() => costBooks.id, {
      onDelete: "set null",
    }),
    assetId: text("asset_id").references(() => assets.id, {
      onDelete: "set null",
    }),
    /** `fuel_receipt` only, as the uploader gave them: what a fuel receipt does not print. */
    odometer: real("odometer"),
    /** The vehicle's unit at upload, for a task whose vehicle is gone. */
    odometerUnit: text("odometer_unit", { enum: ODOMETER_UNITS }),
    fullTank: integer("full_tank", { mode: "boolean" }),
    fuelDate: text("fuel_date"),
    resultJson: text("result_json", { mode: "json" }).$type<AiTaskResult>(),
    dismissReason: text("dismiss_reason"),
    /** When the task left the queue, done or dismissed. */
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    completedVia: text("completed_via", { enum: AI_TASK_CLOSED_VIA }),
    /** Who closed it, done or dismissed (the owner of the token for an API client). */
    completedByUserId: text("completed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Chosen by the caller so a retried upload returns the first task instead of queueing a second; unique per uploader. */
    idempotencyKey: text("idempotency_key"),
    /** What the key stands for (kind, hints, the bytes uploaded), so the same key for another receipt is told apart. */
    idempotencyDigest: text("idempotency_digest"),
    /** The lease: who opened the task last to work on it, and when. Only a soft warning for other clients. */
    claimedByUserId: text("claimed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    index("ai_tasks_status_idx").on(t.status, sql`${t.createdAt} desc`),
    index("ai_tasks_attachment_id_idx").on(t.attachmentId),
    uniqueIndex("ai_tasks_idempotency_idx")
      .on(t.createdByUserId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
);

/**
 * Who added, changed or deleted what (`internal/core/activity*.go`): one row per record a transaction touched, written in that
 * transaction and never changed or pruned. No foreign keys to what it is about, which may be gone. Names are kept as they
 * were. `privateToUserId`: only this person sees the row.
 */
export const activityLog = sqliteTable(
  "activity_log",
  {
    id: id(),
    /** The rows of one request (of one transaction, for what the server does on its own). */
    batchId: text("batch_id").notNull(),
    /** The place within the batch; the first row stands for all of them in the list. */
    seq: integer("seq").notNull(),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    source: text("source", { enum: ACTIVITY_SOURCES }).notNull(),
    tokenName: text("token_name"),
    action: text("action", { enum: ACTIVITY_ACTIONS }).notNull(),
    entityType: text("entity_type", { enum: ACTIVITY_ENTITY_TYPES }).notNull(),
    entityId: text("entity_id").notNull(),
    title: text("title"),
    parentType: text("parent_type", { enum: ACTIVITY_ENTITY_TYPES }),
    parentId: text("parent_id"),
    parentTitle: text("parent_title"),
    changesJson: text("changes_json", { mode: "json" })
      .$type<ActivityChange[]>()
      .notNull()
      .default(sql`'[]'`),
    privateToUserId: text("private_to_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    ...timestamps,
  },
  (t) => [
    index("activity_log_created_at_idx").on(sql`${t.createdAt} desc`),
    uniqueIndex("activity_log_batch_idx").on(t.batchId, t.seq),
    index("activity_log_entity_idx").on(t.entityType, t.entityId),
    index("activity_log_parent_idx").on(t.parentType, t.parentId),
  ],
);
