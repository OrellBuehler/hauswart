export const USER_ROLES = ["admin", "member"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_LOCALES = ["de", "en"] as const;
export type UserLocale = (typeof USER_LOCALES)[number];

export const TOKEN_KINDS = ["mobile", "integration", "ha", "mcp"] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

export const ASSET_KINDS = [
  "device",
  "plant",
  "fixture",
  "vehicle",
  "other",
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const VEHICLE_FUEL_TYPES = [
  "petrol",
  "diesel",
  "electric",
  "hybrid",
  "plugin_hybrid",
  "other",
] as const;
export type VehicleFuelType = (typeof VEHICLE_FUEL_TYPES)[number];

export const ODOMETER_UNITS = ["km", "mi"] as const;
export type OdometerUnit = (typeof ODOMETER_UNITS)[number];

export const TIRE_SEASONS = ["summer", "winter", "all_season"] as const;
export type TireSeason = (typeof TIRE_SEASONS)[number];

export const TIRE_EVENT_KINDS = [
  "mounted",
  "unmounted",
  "tread_measured",
] as const;
export type TireEventKind = (typeof TIRE_EVENT_KINDS)[number];

export const FUEL_UNITS = ["l", "kWh"] as const;
export type FuelUnit = (typeof FUEL_UNITS)[number];

/**
 * Where an odometer reading came from: typed in (`manual`) or written along with another record
 * (`completion`, `service_log`, `fuel_log`, `tire_change`), which then owns it. Every value has a
 * writer today; a feature that records readings on the side (`recordOdometer`) adds its source here.
 */
export const ODOMETER_SOURCES = [
  "manual",
  "completion",
  "service_log",
  "fuel_log",
  "tire_change",
] as const;
export type OdometerSource = (typeof ODOMETER_SOURCES)[number];

/**
 * Why a reading was refused with a 400 on its value field: lower than the reading before its date, or
 * higher than the one after it. Both can be lifted with `force` (a replaced instrument cluster).
 */
export const ODOMETER_REFUSAL_CODES = [
  "lower_than_previous",
  "higher_than_next",
] as const;
export type OdometerRefusalCode = (typeof ODOMETER_REFUSAL_CODES)[number];

/**
 * The parts of a vehicle's 3D model the Garage moves apart: a part is the set of nodes of the model the household
 * assigned to it (`PATCH /assets/{id}/vehicle/model`). A node belongs to one part at most.
 */
export const VEHICLE_MODEL_PARTS = [
  "wheels",
  "engine",
  "energy",
  "body",
  "accessories",
] as const;
export type VehicleModelPart = (typeof VEHICLE_MODEL_PARTS)[number];

/**
 * Why a 3D model upload (`PUT /assets/{id}/vehicle/model`) was refused, in `error.details.code` (see
 * `vehicleModelRefusalDetailsSchema`); the English text is no contract. One code per rule of the file check, in the
 * order the check runs them:
 * - `too_large`: more than 25 MiB (413, like an attachment)
 * - `not_glb`: not a binary glTF (`.glb`) file: shorter than its header or the magic is not `glTF`
 * - `unsupported_container_version`: the GLB container is not version 2
 * - `length_mismatch`: the length the header declares is not the length of the file (cut off, or bytes after the end)
 * - `chunk_out_of_bounds`: a chunk header is cut off or a chunk claims more bytes than the file has left
 * - `first_chunk_not_json`: the first chunk is no JSON chunk (or there is none)
 * - `unexpected_chunk`: anything after the JSON chunk but one BIN chunk: a second JSON chunk, an unknown chunk, a
 *   second BIN chunk
 * - `json_too_large`: the JSON chunk is over 4 MiB
 * - `invalid_json`: the JSON chunk is no UTF-8 text, no JSON, or not an object
 * - `unsupported_gltf_version`: `asset.version` is missing or does not start with `2.`
 * - `external_data`: a buffer or an image names a `uri` (also a `data:` one) or the file has more than one buffer:
 *   everything must live in the BIN chunk
 * - `unsupported_extension`: the model needs a decoder the app cannot run (`details.extension`, see
 *   `VEHICLE_MODEL_EXTENSIONS`)
 * - `sparse_accessor`: an accessor is sparse (refused outright: a loader allocates what it declares)
 * - `invalid_accessor`: a buffer view is not on buffer 0 or does not fit in the BIN chunk (also: there is none), or an
 *   accessor has no buffer view, an unknown type, a count that is no whole number, bounds that are no finite numbers,
 *   or elements that do not fit in their buffer view
 * - `invalid_image`: an embedded image is not on a buffer view, is no PNG or JPEG (WebP is refused), or its header cannot be read
 * - `image_too_large`: an embedded image is over 8192 pixels a side, or all of them together over 64 Mi pixels
 */
export const VEHICLE_MODEL_REFUSAL_CODES = [
  "too_large",
  "not_glb",
  "unsupported_container_version",
  "length_mismatch",
  "chunk_out_of_bounds",
  "first_chunk_not_json",
  "unexpected_chunk",
  "json_too_large",
  "invalid_json",
  "unsupported_gltf_version",
  "external_data",
  "unsupported_extension",
  "sparse_accessor",
  "invalid_accessor",
  "invalid_image",
  "image_too_large",
] as const;
export type VehicleModelRefusalCode =
  (typeof VEHICLE_MODEL_REFUSAL_CODES)[number];

/**
 * The glTF extensions whose data cannot be read without a decoder that runs WebAssembly (or a worker made from a
 * blob), which the app's Content-Security-Policy forbids. A model that needs one is refused with
 * `unsupported_extension` and the name in `details.extension`.
 */
export const VEHICLE_MODEL_EXTENSIONS = [
  "KHR_draco_mesh_compression",
  "EXT_meshopt_compression",
  "KHR_texture_basisu",
] as const;
export type VehicleModelExtension = (typeof VEHICLE_MODEL_EXTENSIONS)[number];

/**
 * Which kind of 409 a cost endpoint answers, in `error.details.code`: the idempotency key stands for another entry,
 * payment or receipt; the finance suggestion named by `financeSuggestionId` (or being accepted or dismissed) is decided
 * already; the entry is tied to a finance item already; the receipt task is not waiting any more (its `details.status`
 * says what it is). A 409 without a code (a fuel log entry owns the entry, a book still has entries, ...) is told apart
 * by its other `details`.
 */
export const COST_CONFLICT_CODES = [
  "idempotency_key_reused",
  "suggestion_decided",
  "entry_tied",
  "receipt_task_closed",
] as const;
export type CostConflictCode = (typeof COST_CONFLICT_CODES)[number];

/** `error.details.code` of the 409 on a completion with a note or a service log entry for an occurrence that is settled. */
export const COMPLETION_CONFLICT_CODES = ["already_settled"] as const;

/**
 * The parts of the household's data that `GET /sync/state` gives a token for: the token changes when anything a screen of
 * that part shows changed, so a client with a copy of the data reads again only the topics whose token moved. A newer
 * server may add a topic; clients read the record they get, not this list.
 */
export const SYNC_TOPICS = [
  "household",
  "tasks",
  "appointments",
  "assets",
  "rooms",
  "contacts",
  "defects",
  "parts",
  "costs",
  "docs",
  "documents",
  "insurance",
  "vehicles",
  "notifications",
  "floorPlans",
] as const;
export type SyncTopic = (typeof SYNC_TOPICS)[number];

/** What a break in the wall of a scanned room is. */
export const FLOOR_PLAN_OPENING_KINDS = ["door", "window", "opening"] as const;
export type FloorPlanOpeningKind = (typeof FLOOR_PLAN_OPENING_KINDS)[number];

/** What a room scan recognises in a room (the categories of Apple's RoomPlan), and `other` for what a newer one adds. */
export const FLOOR_PLAN_OBJECT_KINDS = [
  "refrigerator",
  "stove",
  "oven",
  "dishwasher",
  "washer_dryer",
  "television",
  "fireplace",
  "toilet",
  "bathtub",
  "sink",
  "storage",
  "bed",
  "table",
  "sofa",
  "chair",
  "stairs",
  "other",
] as const;
export type FloorPlanObjectKind = (typeof FLOOR_PLAN_OBJECT_KINDS)[number];

/**
 * Which kind of 409 the `Idempotency-Key` header of a POST answers, in `error.details.code`: the key was used for another
 * request (another operation, other content or a caller with other privileges), or the request that used it is still being
 * carried out (`details.retryAfterSeconds`, also sent as `Retry-After`: the seconds until it is taken over). A key already
 * used by the same request is no error: its first answer is repeated.
 */
export const IDEMPOTENCY_CONFLICT_CODES = [
  "idempotency_key_reused",
  "idempotency_in_progress",
] as const;
export type IdempotencyConflictCode =
  (typeof IDEMPOTENCY_CONFLICT_CODES)[number];

/**
 * Which kind of 403 the settlement endpoints answer, in `error.details.code`: a payment is recorded, changed and deleted
 * by the person who receives it (any member when the receiver has no account, an administrator always), so the person
 * who paid, or anybody else, is refused. A 403 without a code is a missing scope or credential kind.
 */
export const SETTLEMENT_FORBIDDEN_CODES = ["settlement_receiver_only"] as const;
export type SettlementForbiddenCode =
  (typeof SETTLEMENT_FORBIDDEN_CODES)[number];

export const TASK_CATEGORIES = [
  "cleaning",
  "maintenance",
  "filter",
  "plant",
  "waste",
  "inspection",
  "payment",
  "order",
  "warranty",
  "defect",
  "other",
] as const;
export type TaskCategory = (typeof TASK_CATEGORIES)[number];

export const TASK_PRIORITIES = ["low", "normal", "high"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const ASSIGN_MODES = ["none", "fixed", "rotate"] as const;
export type AssignMode = (typeof ASSIGN_MODES)[number];

export const ROTATION_STRATEGIES = ["alternate", "fair"] as const;
export type RotationStrategy = (typeof ROTATION_STRATEGIES)[number];

export const NOTIFY_MODES = ["assignee", "all"] as const;
export type NotifyMode = (typeof NOTIFY_MODES)[number];

export const TASK_SOURCES = [
  "manual",
  "seed",
  "kept",
  "paperless",
  "ha",
  "mcp",
  "system",
] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

export const COMPLETION_SOURCES = [
  "manual",
  "qr",
  "api",
  "mcp",
  "ha",
  "notification",
  "kept",
  "system",
] as const;
export type CompletionSource = (typeof COMPLETION_SOURCES)[number];

export const COMPLETION_KINDS = ["done", "skipped"] as const;
export type CompletionKind = (typeof COMPLETION_KINDS)[number];

export const PREPARATION_KINDS = ["generic", "order_part"] as const;
export type PreparationKind = (typeof PREPARATION_KINDS)[number];

export const PREPARATION_STATES = [
  "not_yet",
  "now",
  "done",
  "in_stock_skip",
] as const;

export const DUE_STATUSES = [
  "ok",
  "open",
  "due",
  "overdue",
  "snoozed",
  "unknown",
] as const;

/** The counts at the top of the dashboard that are days: past, today, the rest of the week (Monday to Sunday). */
export const DUE_PERIODS = ["overdue", "today", "thisWeek"] as const;
export type DuePeriod = (typeof DUE_PERIODS)[number];

export const DUE_KINDS = [
  "exact",
  "deadline",
  "estimated",
  "condition",
  "none",
] as const;

export const DUE_REASONS = [
  "never_completed",
  "completed",
  "skipped",
  "snoozed",
  "seasonal_boundary",
  "missed_occurrences",
  "period_satisfied",
  "missed_previous_period",
  "signal_missing",
  "signal_stale",
  "signal_unavailable",
  "baseline_missing",
  "counter_reset",
  "condition_pending",
  "condition_active",
  "acknowledged",
  "estimate_from_history",
  "no_upcoming_events",
  "no_occurrences",
  "bill_cancelled",
  "bill_overdue",
  "warranty_expired",
  "expired_archive",
] as const;

export const NOTIFICATION_KINDS = [
  "prep",
  "due_soon",
  "due",
  "overdue",
  "digest",
  "info",
  "comment",
  "hint",
  "receipt",
  "budget",
  "defect",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Paraglide message keys for notification titles; `paramsJson` carries the ICU parameters. */
export const NOTIFICATION_TITLE_KEYS = [
  "notification_prep",
  "notification_due_soon",
  "notification_due",
  "notification_due_soon_notes",
  "notification_due_notes",
  "notification_overdue",
  "notification_digest",
  "notification_info",
  "notification_comment",
  "notification_hint",
  "notification_receipt_booked",
  "notification_receipt_booked_more",
  "notification_receipt_dismissed",
  "notification_receipt_dismissed_reason",
  "notification_budget_warning",
  "notification_budget_exceeded",
  "notification_defect",
] as const;
export type NotificationTitleKey = (typeof NOTIFICATION_TITLE_KEYS)[number];

export const DOC_SECTIONS = [
  "general",
  "device",
  "room",
  "emergency",
  "rules",
  "howto",
] as const;
export type DocSection = (typeof DOC_SECTIONS)[number];

/**
 * What an attachment can hang on. `asset`, `room`, `page` and `task` exist in the core; the other
 * owners are registered by their domain with `registerAttachmentOwner` (a type nobody registered
 * is refused at upload). `task_step` is the picture of one step of a task (`PUT /tasks/{id}/steps`).
 */
export const ATTACHMENT_OWNER_TYPES = [
  "asset",
  "room",
  "page",
  "task",
  "defect",
  "service_log",
  "part",
  "asset_hint",
  "contact",
  "cost",
  "insurance_policy",
  "asset_note",
  "tire_set",
  "appointment",
  "ai_task",
  "task_step",
] as const;
export type AttachmentOwnerType = (typeof ATTACHMENT_OWNER_TYPES)[number];

export const CONTACT_KINDS = [
  "installer",
  "property_mgmt",
  "manufacturer_support",
  "emergency",
  "utility",
  "insurance",
  "neighbor",
  "seller",
  "other",
] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

export const ASSET_CONTACT_ROLES = [
  "support",
  "installer",
  "seller",
  "service",
  "other",
] as const;
export type AssetContactRole = (typeof ASSET_CONTACT_ROLES)[number];

export const PART_MOVEMENT_REASONS = ["used", "bought", "correction"] as const;
export type PartMovementReason = (typeof PART_MOVEMENT_REASONS)[number];

export const SERVICE_LOG_KINDS = [
  "maintenance",
  "repair",
  "installation",
  "inspection",
  "replacement",
  "other",
] as const;
export type ServiceLogKind = (typeof SERVICE_LOG_KINDS)[number];

export const DEFECT_STATUSES = [
  "open",
  "reported",
  "in_progress",
  "fixed",
  "rejected",
] as const;
export type DefectStatus = (typeof DEFECT_STATUSES)[number];

export const DEFECT_SEVERITIES = ["low", "medium", "high"] as const;
export type DefectSeverity = (typeof DEFECT_SEVERITIES)[number];

export const DEFECT_DEADLINE_SOURCES = ["manual", "handover"] as const;
export type DefectDeadlineSource = (typeof DEFECT_DEADLINE_SOURCES)[number];

export const DEFECT_EVENT_TYPES = [
  "created",
  "status",
  "comment",
  "correspondence",
] as const;
export type DefectEventType = (typeof DEFECT_EVENT_TYPES)[number];

/** Who set the warranty dates of an asset: a person, or a linked receipt or warranty document. */
export const WARRANTY_SOURCES = ["manual", "document"] as const;
export type WarrantySource = (typeof WARRANTY_SOURCES)[number];

/** Systems that hold the household's documents; each is also an integration kind. */
export const DOCUMENT_PROVIDERS = ["paperless"] as const;
export type DocumentProviderKind = (typeof DOCUMENT_PROVIDERS)[number];

/** What a linked document is for. */
export const DOCUMENT_LINK_ROLES = [
  "manual",
  "receipt",
  "warranty",
  "datasheet",
  "correspondence",
  "invoice",
  "policy",
  "registration",
  "other",
] as const;
export type DocumentLinkRole = (typeof DOCUMENT_LINK_ROLES)[number];

/** What a document can be linked to (a subset of the attachment owner types; the owner registry checks existence). */
export const DOCUMENT_LINK_OWNER_TYPES = [
  "asset",
  "room",
  "page",
  "task",
  "defect",
  "service_log",
  "part",
  "contact",
  "cost",
  "insurance_policy",
] as const;
export type DocumentLinkOwnerType = (typeof DOCUMENT_LINK_OWNER_TYPES)[number];

export const DOCUMENT_UPLOAD_STATUSES = [
  "queued",
  "uploading",
  "processing",
  "done",
  "failed",
] as const;
export type DocumentUploadStatus = (typeof DOCUMENT_UPLOAD_STATUSES)[number];

export const WARRANTY_STATUSES = ["valid", "expiring", "expired"] as const;
export type WarrantyStatus = (typeof WARRANTY_STATUSES)[number];

export const COMMENT_ENTITY_TYPES = [
  "task",
  "defect",
  "asset",
  "room",
  "part",
  "contact",
  "service_log",
  "asset_hint",
  "doc_page",
  "cost",
  "insurance_policy",
  "appointment",
] as const;
export type CommentEntityType = (typeof COMMENT_ENTITY_TYPES)[number];

export const HINT_KINDS = ["tip", "rule", "warning"] as const;
export type HintKind = (typeof HINT_KINDS)[number];

export const FEED_SCOPES = ["mine", "all"] as const;
export type FeedScope = (typeof FEED_SCOPES)[number];

export const GUEST_SECTIONS = [
  "emergency",
  "rules",
  "contacts",
  "devices",
  "howto",
] as const;
export type GuestSection = (typeof GUEST_SECTIONS)[number];

export const GUEST_LINK_STATUSES = [
  "active",
  "scheduled",
  "expired",
  "revoked",
] as const;
export type GuestLinkStatus = (typeof GUEST_LINK_STATUSES)[number];

/** Outward systems a household can connect; the adapters live in `server/integrations/`. */
export const INTEGRATION_KINDS = [
  "homeassistant",
  "paperless",
  "kept",
] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/** `household`: one connection for everybody, changed by administrators. `user`: each person connects their own. */
export const INTEGRATION_LEVELS: Record<IntegrationKind, "household" | "user"> =
  { homeassistant: "household", paperless: "user", kept: "user" };

export const INTEGRATION_STATUSES = ["ok", "error", "unknown"] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

/**
 * Calendar systems hauswart can push items into. Each is also an integration kind (its connection
 * decides the level of a target); the adapters register a provider under this name.
 */
export const CALENDAR_PROVIDERS = [
  "homeassistant",
] as const satisfies readonly IntegrationKind[];
export type CalendarProviderKind = (typeof CALENDAR_PROVIDERS)[number];

/** What a calendar target can carry; the order is the order they are listed in. */
export const CALENDAR_ITEM_KINDS = [
  "appointments",
  "task_due",
  "preparations",
  "defect_deadlines",
  "insurance_deadlines",
  "warranty_ends",
] as const;
export type CalendarItemKind = (typeof CALENDAR_ITEM_KINDS)[number];

/** Only `push` (hauswart writes, the calendar is never read back) exists; `pull` and `both` would join here. */
export const CALENDAR_DIRECTIONS = ["push"] as const;
export type CalendarDirection = (typeof CALENDAR_DIRECTIONS)[number];

/** Items that only have a date (due dates, deadlines) become all-day events or events at a fixed time of day. */
export const CALENDAR_TIMED_MODES = ["all_day", "timed"] as const;
export type CalendarTimedMode = (typeof CALENDAR_TIMED_MODES)[number];

/** What to do with an item whose event somebody deleted in the calendar: write it again or leave it deleted. */
export const CALENDAR_REMOTE_DELETE_POLICIES = ["recreate", "forget"] as const;
export type CalendarRemoteDeletePolicy =
  (typeof CALENDAR_REMOTE_DELETE_POLICIES)[number];

/** Who wins when both sides changed an event. Only hauswart can today; `remote_wins` needs the pull direction. */
export const CALENDAR_CONFLICT_POLICIES = ["hauswart_wins"] as const;
export type CalendarConflictPolicy =
  (typeof CALENDAR_CONFLICT_POLICIES)[number];

/** `synced`: hauswart wrote the event. `forgotten`: it was deleted in the calendar on purpose and is not written again. */
export const CALENDAR_LINK_STATUSES = ["synced", "forgotten"] as const;
export type CalendarLinkStatus = (typeof CALENDAR_LINK_STATUSES)[number];

/** Outward delivery paths a person can address (one target per phone, speaker, ...). */
export const NOTIFICATION_TARGET_CHANNELS = ["ha_notify"] as const;
export type NotificationTargetChannel =
  (typeof NOTIFICATION_TARGET_CHANNELS)[number];

/** Notification kinds a person can choose to receive outside the app. */
export const PUSH_STAGES = [
  "prep",
  "due_soon",
  "due",
  "overdue",
  "digest",
  "hint",
  "comment",
  "defect",
  "receipt",
  "budget",
] as const;
export type PushStage = (typeof PUSH_STAGES)[number];
/** The stages a client knows when it does not say so: those of the apps up to 1.3.0. Never add one; newer clients name theirs. */
export const FIRST_PUSH_STAGES: readonly PushStage[] = [
  "prep",
  "due_soon",
  "due",
  "overdue",
  "digest",
  "hint",
  "comment",
  "receipt",
  "budget",
];
export const DEFAULT_PUSH_STAGES: readonly PushStage[] = [
  "prep",
  "due_soon",
  "due",
  "overdue",
  "hint",
  "comment",
  "defect",
  "receipt",
  "budget",
];

/** Which of Apple's push services knows an iPhone: `production` for TestFlight and the App Store, `sandbox` for a build from Xcode. */
export const APNS_ENVIRONMENTS = ["production", "sandbox"] as const;
export type ApnsEnvironment = (typeof APNS_ENVIRONMENTS)[number];

export const DELIVERY_STATUSES = [
  "sent",
  "failed",
  "deferred",
  "skipped",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const COST_CATEGORIES = [
  "repair",
  "utilities",
  "renewal_fund",
  "purchase",
  "mortgage_interest",
  "mortgage_principal",
  "insurance",
  "renovation",
  "maintenance",
  "fuel",
  "taxes_fees",
  "groceries",
  "household",
  "dining",
  "leisure",
  "travel",
  "health",
  "gifts",
  "transport",
  "subscriptions",
  "other",
] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];

/** Whether a category counts as an expense by default; a mortgage repayment is equity, not a cost. */
export const COST_CATEGORY_COUNTS_AS_EXPENSE: Record<CostCategory, boolean> = {
  repair: true,
  utilities: true,
  renewal_fund: true,
  purchase: true,
  mortgage_interest: true,
  mortgage_principal: false,
  insurance: true,
  renovation: true,
  maintenance: true,
  fuel: true,
  taxes_fees: true,
  groceries: true,
  household: true,
  dining: true,
  leisure: true,
  travel: true,
  health: true,
  gifts: true,
  transport: true,
  subscriptions: true,
  other: true,
};

/** How a cost is divided between the household's people: by ownership share, equally, by explicit shares, or not at all. */
export const COST_SPLIT_MODES = [
  "ownership",
  "equal",
  "custom",
  "none",
] as const;
export type CostSplitMode = (typeof COST_SPLIT_MODES)[number];

/**
 * How a book splits an entry that names no split. `custom` is left out: it needs explicit shares, which a default
 * cannot carry.
 */
export const COST_BOOK_SPLIT_MODES = ["ownership", "equal", "none"] as const;
export type CostBookSplitMode = (typeof COST_BOOK_SPLIT_MODES)[number];

/**
 * How the shares of a `custom` split were entered: in percent (`shares`, basis points) or as each person's exact amount
 * (`shareAmounts`, minor units).
 */
export const COST_CUSTOM_SPLIT_BY = ["percent", "amount"] as const;
export type CostCustomSplitBy = (typeof COST_CUSTOM_SPLIT_BY)[number];

/** Swiss tax distinction: value-preserving (maintenance) costs are deductible, value-increasing (investment) ones are not. */
export const COST_DEDUCTIBLE = [
  "unknown",
  "maintenance",
  "investment",
  "no",
] as const;
export type CostDeductible = (typeof COST_DEDUCTIBLE)[number];

export const COST_SOURCES = [
  "manual",
  "finance_transaction",
  "finance_bill",
  "recurring",
] as const;
export type CostSource = (typeof COST_SOURCES)[number];

/** Colour keys of a cost tag; the client maps them to classes. */
export const COST_TAG_COLORS = [
  "gray",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
] as const;
export type CostTagColor = (typeof COST_TAG_COLORS)[number];

/** What a budget covers: one calendar month or one calendar year. */
export const COST_BUDGET_PERIODS = ["month", "year"] as const;
export type CostBudgetPeriod = (typeof COST_BUDGET_PERIODS)[number];

/** How often a recurring cost falls due; `interval` stretches it ("every 2 months"). */
export const COST_RECURRENCE_FREQUENCIES = [
  "monthly",
  "quarterly",
  "yearly",
] as const;
export type CostRecurrenceFrequency =
  (typeof COST_RECURRENCE_FREQUENCIES)[number];

/** Why the last attempt to book a recurring cost failed; null while it works. */
export const COST_RECURRENCE_ERRORS = ["book_archived", "failed"] as const;
export type CostRecurrenceError = (typeof COST_RECURRENCE_ERRORS)[number];

/**
 * Where a line of the cost forecast comes from: a recurring cost, the premium of an insurance policy, a bill of the finance
 * app, a payment that repeats in the booked entries (`history`), a task that costs something, or a device that reaches the
 * end of its life.
 */
export const COST_FORECAST_SOURCES = [
  "recurring",
  "insurance",
  "bill",
  "history",
  "task",
  "replacement",
] as const;
export type CostForecastSource = (typeof COST_FORECAST_SOURCES)[number];

/** What the forecast groups its lines by. */
export const COST_FORECAST_AREAS = [
  "insurance",
  "regular",
  "maintenance",
  "replacement",
  "bills",
] as const;
export type CostForecastArea = (typeof COST_FORECAST_AREAS)[number];

/**
 * Whether a line of the forecast is in its totals. `possible`: a device past its expected life, which can fail any day and
 * is only in `possibleMinor`. The others are in no total: `duplicate` (the same payment as `duplicateOf`), `excluded` (by
 * the household), `other_currency`, `no_amount` (nobody knows what it costs) and `not_expense` (equity, such as paying off
 * a mortgage).
 */
export const COST_FORECAST_STATES = [
  "counted",
  "possible",
  "duplicate",
  "excluded",
  "other_currency",
  "no_amount",
  "not_expense",
] as const;
export type CostForecastState = (typeof COST_FORECAST_STATES)[number];

/** Where the amount of a line comes from; `basedOn` says how many payments a `past_*` amount is the average of. */
export const COST_FORECAST_BASES = [
  "fixed",
  "expected",
  "past_payments",
  "past_costs",
  "parts",
  "purchase_price",
  "unknown",
] as const;
export type CostForecastBasis = (typeof COST_FORECAST_BASES)[number];

export const COST_FORECAST_CHOICES = ["include", "exclude"] as const;
export type CostForecastChoice = (typeof COST_FORECAST_CHOICES)[number];

/**
 * Why `POST /costs/import` refused a file or a request, in `error.details.code` of a 400 `invalid_request` (413 for
 * `too_large`, 415 for `unsupported_type`, 503 `internal` for `busy`). `invalid_rows`: booking was asked for while rows have
 * errors and `skipInvalid` is off; `mapping_invalid` carries `details.field`, the path in the options that is wrong.
 */
export const COST_IMPORT_ERROR_CODES = [
  "empty",
  "too_large",
  "unsupported_type",
  "encrypted",
  "unreadable",
  "timeout",
  "busy",
  "too_many_rows",
  "too_many_columns",
  "no_header_row",
  "unknown_sheet",
  "mapping_invalid",
  "invalid_rows",
] as const;
export type CostImportErrorCode = (typeof COST_IMPORT_ERROR_CODES)[number];

/**
 * What `too_large` (413) of `POST /costs/import` names in `details.limit`: `request` (the request body is larger than the file
 * and the options may be together), `file` (the file is over 5 MiB), `entries` (zip entries), `unzipped` (a part or all parts
 * of an xlsx read together), `sheets`, `cells`, `strings` (shared strings), `styles` (number or cell formats), `memory` (the
 * parser process went past its memory budget or its answer was too large) and `costs` (more cost entries to book than one
 * import takes in this household; with `details.max` and `details.entries`).
 */
export const COST_IMPORT_TOO_LARGE_LIMITS = [
  "request",
  "file",
  "entries",
  "unzipped",
  "sheets",
  "cells",
  "strings",
  "styles",
  "memory",
  "costs",
] as const;
export type CostImportTooLargeLimit =
  (typeof COST_IMPORT_TOO_LARGE_LIMITS)[number];

/**
 * What a row of an imported sheet says about itself, in its `errors` (the row cannot be booked) or `warnings`.
 * `amount_ambiguous`: the amount, or a value of a person's column (`field` `persons`), reads both ways (1.234 or 1,234);
 * `mapping.decimalSeparator` settles it. `imported_partially`: some of the entries this row books were booked from this file
 * before and others are missing, and the row cannot be completed as it was booked. `imported_differently` (a warning on a row
 * that is `alreadyImported`): what was booked from this row before differs from what this run would book, or was booked as
 * the other kind (a payment, an entry). `looks_like_total`: the row's title is a total word (`Total`, `Summe`, ...) but it has
 * a date and an amount, so it is read as a row; leave it out if it sums up the rows above. `hidden_row`: the row is hidden
 * in the workbook (by hand or by a filter) and read like any other (xlsx only; a legacy workbook does not say).
 */
export const COST_IMPORT_ROW_CODES = [
  // errors
  "missing_value",
  "invalid_date",
  "date_ambiguous",
  "date_out_of_range",
  "invalid_amount",
  "zero_amount",
  "amount_out_of_range",
  "amount_ambiguous",
  "invalid_currency",
  "invalid_value",
  "unknown_book",
  "book_archived",
  "unknown_person",
  "non_member_value",
  "invalid_share",
  "no_share",
  "shares_do_not_add_up",
  "paid_does_not_add_up",
  "payer_undetermined",
  "payment_parties",
  "too_many_tags",
  "tag_invalid",
  "tag_limit",
  "imported_partially",
  // warnings
  "imported_differently",
  "title_from_payee",
  "date_from_created",
  "title_truncated",
  "payee_truncated",
  "notes_truncated",
  "amount_rounded",
  "shares_as_weights",
  "several_payers",
  "looks_like_payment",
  "payer_missing",
  "split_not_reproduced",
  "deductible_reset",
  "unknown_asset",
  "unknown_room",
  "unknown_defect",
  "partial_duplicate",
  "looks_like_total",
  "hidden_row",
] as const;
export type CostImportRowCode = (typeof COST_IMPORT_ROW_CODES)[number];

/** The field of a row an error or warning is about. */
export const COST_IMPORT_FIELDS = [
  "date",
  "createdOn",
  "title",
  "amount",
  "currency",
  "category",
  "payee",
  "notes",
  "payer",
  "recipient",
  "book",
  "tags",
  "kind",
  "split",
  "countsAsExpense",
  "deductible",
  "asset",
  "room",
  "defect",
  "persons",
] as const;
export type CostImportField = (typeof COST_IMPORT_FIELDS)[number];

/** What booking would do with a row: book cost entries, record a payment between two people, or nothing. */
export const COST_IMPORT_ROW_ACTIONS = ["entry", "payment", "skip"] as const;
export type CostImportRowAction = (typeof COST_IMPORT_ROW_ACTIONS)[number];

/** Why a row books nothing. */
export const COST_IMPORT_SKIP_REASONS = [
  "empty",
  "footer",
  "override",
  "invalid",
  "duplicate",
  "already_imported",
  "payments_skipped",
] as const;
export type CostImportSkipReason = (typeof COST_IMPORT_SKIP_REASONS)[number];

/** The shape a sheet was recognised as; `generic` when its headers matched none of the known exports. */
export const COST_IMPORT_LAYOUTS = [
  "hauswart_csv",
  "splid",
  "splitwise",
  "tricount",
  "generic",
] as const;
export type CostImportLayout = (typeof COST_IMPORT_LAYOUTS)[number];

export const COST_IMPORT_FORMATS = ["xlsx", "xls", "csv"] as const;
export type CostImportFormat = (typeof COST_IMPORT_FORMATS)[number];

/**
 * How the columns that belong to people are read: `none` (no such columns: the default split, or the split column),
 * `share` (one column per person: that person's share), `paid_and_share` (two per person: what they paid and their share)
 * or `net` (one per person: the change of their balance, paid minus share).
 */
export const COST_IMPORT_PERSON_MODES = [
  "none",
  "share",
  "paid_and_share",
  "net",
] as const;
export type CostImportPersonMode = (typeof COST_IMPORT_PERSON_MODES)[number];

/** What a share column holds: an amount of money, a percentage, or a weight (2 bears twice what 1 bears). */
export const COST_IMPORT_SHARE_UNITS = ["amount", "percent", "weight"] as const;
export type CostImportShareUnit = (typeof COST_IMPORT_SHARE_UNITS)[number];

export const COST_IMPORT_PERSON_ROLES = ["share", "paid", "net"] as const;
export type CostImportPersonRole = (typeof COST_IMPORT_PERSON_ROLES)[number];

/** What a column mostly holds, judged from its cells. */
export const COST_IMPORT_COLUMN_KINDS = [
  "empty",
  "date",
  "number",
  "text",
  "mixed",
] as const;
export type CostImportColumnKind = (typeof COST_IMPORT_COLUMN_KINDS)[number];

/** Which part of a text date is the day: `dmy` 15.03.2024, `mdy` 03/15/2024, `ymd` 2024-03-15. */
export const COST_IMPORT_DATE_ORDERS = ["dmy", "mdy", "ymd"] as const;
export type CostImportDateOrder = (typeof COST_IMPORT_DATE_ORDERS)[number];

/** `tasks.externalSource` of the tasks that follow a bill in a finance system. */
export const FINANCE_BILL_TASK_SOURCE = "finance_bill";

/**
 * `link`: a transaction of the finance system that looks like a cost entry somebody booked by hand; accepting it ties the
 * entry to the transaction instead of booking a second one.
 */
export const FINANCE_SUGGESTION_KINDS = [
  "cost",
  "bill_task",
  "asset",
  "link",
] as const;
export type FinanceSuggestionKind = (typeof FINANCE_SUGGESTION_KINDS)[number];

export const FINANCE_SUGGESTION_STATUSES = [
  "pending",
  "accepted",
  "dismissed",
] as const;
export type FinanceSuggestionStatus =
  (typeof FINANCE_SUGGESTION_STATUSES)[number];

/** `open`: to be mentioned at the next appointment. `resolved`: addressed, converted to a defect or dismissed. */
export const ASSET_NOTE_STATUSES = ["open", "resolved"] as const;
export type AssetNoteStatus = (typeof ASSET_NOTE_STATUSES)[number];
/** What a list of notes can be asked for. */
export const ASSET_NOTE_STATUS_FILTERS = ["open", "resolved", "all"] as const;

/**
 * `planned`: still to come (or not yet closed). `done`: it took place. `cancelled`: it will not take
 * place. Any status can be set from any other; completing through the API also completes the task.
 */
export const APPOINTMENT_STATUSES = ["planned", "done", "cancelled"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const INSURANCE_TYPES = [
  "motor_liability",
  "motor_partial_casco",
  "motor_full_casco",
  "household",
  "personal_liability",
  "building",
  "legal",
  "travel",
  "health",
  "life",
  "other",
] as const;
export type InsuranceType = (typeof INSURANCE_TYPES)[number];

export const INSURANCE_PREMIUM_PERIODS = [
  "monthly",
  "quarterly",
  "semiannual",
  "annual",
] as const;
export type InsurancePremiumPeriod = (typeof INSURANCE_PREMIUM_PERIODS)[number];

/** `auto`: renews by itself unless cancelled in time. `fixed`: ends on its end date, nothing to cancel. */
export const INSURANCE_RENEWALS = ["auto", "fixed"] as const;
export type InsuranceRenewal = (typeof INSURANCE_RENEWALS)[number];

/**
 * The kinds of work the receipt queue (`ai_tasks`) holds. A client can queue `receipt` and `fuel_receipt`; the
 * others are named so that adding one is a change of the request schema and the tools, not of the table.
 */
export const AI_TASK_KINDS = [
  "receipt",
  "fuel_receipt",
  "service_invoice",
  "insurance_policy",
] as const;
export type AiTaskKind = (typeof AI_TASK_KINDS)[number];

/** The kinds `POST /ai-tasks` accepts. */
export const AI_TASK_QUEUEABLE_KINDS = [
  "receipt",
  "fuel_receipt",
] as const satisfies readonly AiTaskKind[];

/** `pending`: waiting to be processed. `done`: processed, its entries are marked for review. `dismissed`: nothing to book. */
export const AI_TASK_STATUSES = ["pending", "done", "dismissed"] as const;
export type AiTaskStatus = (typeof AI_TASK_STATUSES)[number];

/** How a task was closed: by a person in the browser (`session`) or by an API token of this kind. */
export const AI_TASK_CLOSED_VIA = ["session", ...TOKEN_KINDS] as const;
export type AiTaskClosedVia = (typeof AI_TASK_CLOSED_VIA)[number];

/** What the activity log keeps a record of (`GET /activity`): one name per kind of thing. A newer server may add one. */
export const ACTIVITY_ENTITY_TYPES = [
  "household",
  "user",
  "room",
  "floor_plan",
  "asset",
  "asset_note",
  "asset_hint",
  "service_log",
  "odometer_reading",
  "tire_set",
  "fuel_log",
  "task",
  "task_preparation",
  "task_completion",
  "appointment",
  "contact",
  "defect",
  "part",
  "part_movement",
  "doc_page",
  "comment",
  "attachment",
  "document_link",
  "insurance_policy",
  "cost_book",
  "cost_entry",
  "cost_tag",
  "cost_budget",
  "cost_recurrence",
  "settlement",
  "receipt",
  "connection",
  "calendar_target",
  "calendar_feed",
  "guest_link",
] as const;
export type ActivityEntityType = (typeof ACTIVITY_ENTITY_TYPES)[number];

/** The parts of the household the log can be narrowed to. Comments, files and linked documents belong to the part of what they are on. */
export const ACTIVITY_AREAS = [
  "tasks",
  "appointments",
  "assets",
  "vehicles",
  "rooms",
  "docs",
  "defects",
  "parts",
  "contacts",
  "costs",
  "insurance",
  "household",
] as const;
export type ActivityArea = (typeof ACTIVITY_AREAS)[number];

/** `archived` and `restored`: put away and taken back. `undone`: a completion that was taken back. */
export const ACTIVITY_ACTIONS = [
  "created",
  "updated",
  "archived",
  "restored",
  "undone",
  "deleted",
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

/**
 * How a change was made: in the browser (`web`), in the phone app (`app`), by an assistant over MCP (`assistant`), by another
 * program with an API token (`api`, or `ha` for one made for Home Assistant), with the button of a notification, or by
 * hauswart itself (`automation`).
 */
export const ACTIVITY_SOURCES = [
  "web",
  "app",
  "assistant",
  "api",
  "ha",
  "notification",
  "automation",
] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

/**
 * How to read the `value` of a change, which is always text. `money`: minor units, with `currency`. `share`: basis points.
 * `choice`: a value of the field's enum. `reference`: an id, with the name in `label`. `json`: a JSON document (a schedule).
 * `changed`: the field changed and what it holds is not kept (a token, an address, text in a secret block).
 */
export const ACTIVITY_VALUE_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "instant",
  "money",
  "share",
  "choice",
  "reference",
  "json",
  "changed",
] as const;
export type ActivityValueType = (typeof ACTIVITY_VALUE_TYPES)[number];
