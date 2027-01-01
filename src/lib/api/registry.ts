import { z } from "zod";
import { MCP_PATH, VERSIONED_API_PATH } from "./constants";
import {
  VEHICLE_MODEL_EXTENSIONS,
  VEHICLE_MODEL_PARTS,
  VEHICLE_MODEL_REFUSAL_CODES,
  type CostImportErrorCode,
  type CostImportTooLargeLimit,
} from "./enums";
import type { ErrorCode } from "./errors";
import type { Scope } from "./scopes";
import {
  emptySchema,
  idParamsSchema,
  paginationQuerySchema as paginationQueryOnlySchema,
  binaryResponseSchema,
} from "./schemas/common";
import {
  changePasswordRequestSchema,
  loginRequestSchema,
  meResponseSchema,
  setupRequestSchema,
  setupStatusSchema,
  signInCodeResponseSchema,
  tokenFromCodeRequestSchema,
  tokenRequestSchema,
  tokenResponseSchema,
  updateMeRequestSchema,
  userEnvelopeSchema,
} from "./schemas/auth";
import {
  confirmPasswordRequestSchema,
  createPasskeyRequestSchema,
  enableTwoFactorRequestSchema,
  passkeyCreationOptionsSchema,
  passkeyRequestOptionsSchema,
  passkeySchema,
  passkeySignInRequestSchema,
  recoveryCodesSchema,
  securitySchema,
  twoFactorSetupSchema,
} from "./schemas/security";
import {
  createTokenRequestSchema,
  createdTokenSchema,
  listTokensResponseSchema,
} from "./schemas/tokens";
import {
  adminUserEnvelopeSchema,
  createUserRequestSchema,
  listDirectoryResponseSchema,
  listUsersResponseSchema,
  revokeTokensResponseSchema,
  updateUserRequestSchema,
} from "./schemas/users";
import {
  activityEntrySchema,
  listActivityQuerySchema,
  listActivityResponseSchema,
} from "./schemas/activity";
import { syncStateSchema } from "./schemas/sync";
import { healthResponseSchema, openApiDocumentSchema } from "./schemas/system";
import { mcpRequestSchema } from "./schemas/mcp";
import {
  FLOOR_PLAN_MAX_REQUEST_BYTES,
  floorPlanAssetSchema,
  floorPlanRoomParamsSchema,
  floorPlanRoomSchema,
  floorPlanSchema,
  listFloorPlansQuerySchema,
  listFloorPlansResponseSchema,
  placeAssetRequestSchema,
  saveFloorPlanScanRequestSchema,
  updateFloorPlanRequestSchema,
  updateFloorPlanRoomRequestSchema,
} from "./schemas/floor-plans";
import {
  assetByQrParamsSchema,
  assetSchema,
  createAssetRequestSchema,
  listAssetsQuerySchema,
  listAssetsResponseSchema,
  updateAssetRequestSchema,
} from "./schemas/assets";
import {
  createRoomRequestSchema,
  importRoomAreasRequestSchema,
  importRoomAreasResponseSchema,
  listRoomsQuerySchema,
  listRoomsResponseSchema,
  roomSchema,
  updateRoomRequestSchema,
} from "./schemas/rooms";
import {
  completePreparationRequestSchema,
  completeTaskRequestSchema,
  completeTaskResponseSchema,
  createPreparationRequestSchema,
  createTaskRequestSchema,
  dueResultSchema,
  listCompletionsQuerySchema,
  listCompletionsResponseSchema,
  listPreparationsResponseSchema,
  listTasksQuerySchema,
  listTasksResponseSchema,
  preparationParamsSchema,
  preparationSchema,
  previewTaskRequestSchema,
  skipTaskRequestSchema,
  snoozeTaskRequestSchema,
  taskDetailSchema,
  taskSchema,
  updatePreparationRequestSchema,
  updateTaskRequestSchema,
} from "./schemas/tasks";
import {
  putTaskStepsRequestSchema,
  taskStepsSchema,
} from "./schemas/task-steps";
import {
  dashboardSchema,
  statsQuerySchema,
  statsSchema,
} from "./schemas/dashboard";
import {
  listNotificationsQuerySchema,
  listNotificationsResponseSchema,
  notificationIdParamsSchema,
  notificationSchema,
  readAllResponseSchema,
  unreadCountResponseSchema,
} from "./schemas/notifications";
import {
  householdSchema,
  updateHouseholdRequestSchema,
} from "./schemas/household";
import {
  createPageRequestSchema,
  docPageSchema,
  listPagesQuerySchema,
  listPagesResponseSchema,
  listRevisionsResponseSchema,
  pageParamsSchema,
  pageRevisionParamsSchema,
  pageRevisionSchema,
  previewPageRequestSchema,
  previewPageResponseSchema,
  updatePageRequestSchema,
} from "./schemas/docs";
import {
  ATTACHMENT_CONTENT_TYPES,
  ATTACHMENT_PREVIEW_CONTENT_TYPES,
  MAX_UPLOAD_REQUEST_BYTES,
  PAGE_COUNT_HEADER,
  attachFromUrlRequestSchema,
  attachmentContentQuerySchema,
  attachmentPreviewQuerySchema,
  attachmentSchema,
  listAttachmentsQuerySchema,
  listAttachmentsResponseSchema,
  updateAttachmentRequestSchema,
  uploadAttachmentRequestSchema,
} from "./schemas/attachments";
import { searchQuerySchema, searchResponseSchema } from "./schemas/search";
import {
  createDocumentLinkRequestSchema,
  documentDetailSchema,
  documentLinkSchema,
  documentParamsSchema,
  documentSuggestionsQuerySchema,
  documentSuggestionsResponseSchema,
  documentUploadParamsSchema,
  documentUploadSchema,
  downloadQuerySchema,
  listCorrespondentsResponseSchema,
  listCustomFieldsResponseSchema,
  listDocumentLinksQuerySchema,
  listDocumentLinksResponseSchema,
  listDocumentsQuerySchema,
  listDocumentsResponseSchema,
  listGroupsResponseSchema,
  listPickerQuerySchema,
  listStoragePathsResponseSchema,
  listTagsResponseSchema,
  pushToDocumentsRequestSchema,
} from "./schemas/documents";

import {
  assetContactParamsSchema,
  assetContactSchema,
  contactDetailSchema,
  contactSchema,
  createContactRequestSchema,
  linkAssetContactRequestSchema,
  listAssetContactsResponseSchema,
  listContactsQuerySchema,
  listContactsResponseSchema,
  updateContactRequestSchema,
} from "./schemas/contacts";
import {
  assetPartParamsSchema,
  assetPartSchema,
  createPartRequestSchema,
  linkAssetPartRequestSchema,
  linkTaskPartRequestSchema,
  listAssetPartsResponseSchema,
  listMovementsResponseSchema,
  listOrderNowResponseSchema,
  listPartsQuerySchema,
  listPartsResponseSchema,
  listTaskPartsResponseSchema,
  markOrderedRequestSchema,
  partDetailSchema,
  partSchema,
  stockMovementRequestSchema,
  taskPartSchema,
  updatePartRequestSchema,
  updateTaskPartRequestSchema,
} from "./schemas/parts";
import {
  createServiceLogRequestSchema,
  listAssetServiceLogQuerySchema,
  listServiceLogQuerySchema,
  listServiceLogResponseSchema,
  serviceLogEntrySchema,
  serviceLogParamsSchema,
  updateServiceLogRequestSchema,
} from "./schemas/service-log";
import {
  vehicleStatsQuerySchema,
  vehicleStatsSchema,
} from "./schemas/vehicle-stats";
import {
  createFuelLogRequestSchema,
  fuelLogSchema,
  listFuelLogsQuerySchema,
  listFuelLogsResponseSchema,
  updateFuelLogRequestSchema,
} from "./schemas/fuel-logs";
import {
  createTireSetRequestSchema,
  listTireSetsQuerySchema,
  listTireSetsResponseSchema,
  measureTreadRequestSchema,
  mountTireSetRequestSchema,
  tireSetDetailSchema,
  tireSetMountParamsSchema,
  updateTireSetRequestSchema,
} from "./schemas/tire-sets";
import {
  listOdometerQuerySchema,
  listOdometerResponseSchema,
  odometerReadingSchema,
  putVehicleRequestSchema,
  recordOdometerRequestSchema,
  vehicleSchema,
} from "./schemas/vehicles";
import {
  MAX_MODEL_REQUEST_BYTES,
  VEHICLE_MODEL_CONTENT_TYPE,
  patchVehicleModelRequestSchema,
  putVehicleModelRequestSchema,
  vehicleModelSchema,
} from "./schemas/vehicle-models";
import {
  addDefectEventRequestSchema,
  changeDefectStatusRequestSchema,
  createDefectRequestSchema,
  defectDetailSchema,
  defectEventSchema,
  defectSchema,
  defectTimelineResponseSchema,
  exportDefectsQuerySchema,
  listDefectsQuerySchema,
  listDefectsResponseSchema,
  updateDefectRequestSchema,
} from "./schemas/defects";
import {
  listWarrantiesQuerySchema,
  listWarrantiesResponseSchema,
} from "./schemas/warranties";
import {
  createHintRequestSchema,
  hintSchema,
  listAssetHintsResponseSchema,
  listHintsQuerySchema,
  updateHintRequestSchema,
} from "./schemas/hints";
import {
  actionRequestSchema,
  actionResponseSchema,
  integrationKindParamsSchema,
  integrationSchema,
  listAreasResponseSchema,
  listCalendarsResponseSchema,
  listDevicesResponseSchema,
  listEntitiesQuerySchema,
  listEntitiesResponseSchema,
  listIntegrationsResponseSchema,
  listNotifyServicesResponseSchema,
  saveIntegrationRequestSchema,
  testIntegrationResponseSchema,
} from "./schemas/integrations";
import {
  notificationSettingsResponseSchema,
  notificationSettingsSchema,
} from "./schemas/notification-settings";
import {
  appPushRequestSchema,
  appPushSchema,
  pushDeviceRequestSchema,
  pushDeviceSchema,
  pushDevicesResponseSchema,
  pushTestResponseSchema,
} from "./schemas/push";
import {
  commentSchema,
  createCommentRequestSchema,
  listCommentsQuerySchema,
  listCommentsResponseSchema,
  updateCommentRequestSchema,
} from "./schemas/comments";

import {
  calendarSyncResponseSchema,
  calendarTargetSchema,
  createCalendarTargetRequestSchema,
  deleteCalendarTargetQuerySchema,
  listCalendarTargetsResponseSchema,
  updateCalendarTargetRequestSchema,
} from "./schemas/calendar-sync";
import {
  calendarFeedSchema,
  createCalendarFeedRequestSchema,
  createGuestLinkRequestSchema,
  createdGuestLinkSchema,
  emergencySchema,
  exportEmergencyQuerySchema,
  guestLinkSchema,
  listCalendarFeedsResponseSchema,
  listGuestLinksResponseSchema,
  updateCalendarFeedRequestSchema,
  updateGuestLinkRequestSchema,
} from "./schemas/share";

import {
  AI_TASK_PREVIEW_CONTENT_TYPES,
  aiTaskSchema,
  aiTaskCountSchema,
  completeAiTaskRequestSchema,
  countAiTasksQuerySchema,
  createAiTaskRequestSchema,
  dismissAiTaskRequestSchema,
  listAiTasksQuerySchema,
  listAiTasksResponseSchema,
} from "./schemas/ai-tasks";
import {
  costBalancesQuerySchema,
  costBalancesSchema,
  costEntrySchema,
  costsSummaryQuerySchema,
  costsSummarySchema,
  createCostRequestSchema,
  exchangeRatesSchema,
  exportCostsQuerySchema,
  listCostsQuerySchema,
  listCostsResponseSchema,
  moveCostsToBookRequestSchema,
  moveCostsToBookResultSchema,
  recentCategoriesQuerySchema,
  recentCategoriesSchema,
  updateCostRequestSchema,
} from "./schemas/costs";
import {
  COST_IMPORT_MAX_REQUEST_BYTES,
  costImportRequestSchema,
  costImportResultSchema,
} from "./schemas/cost-import";
import {
  costBookSchema,
  createCostBookRequestSchema,
  listCostBooksQuerySchema,
  listCostBooksResponseSchema,
  setCostBookParticipantsRequestSchema,
  updateCostBookRequestSchema,
} from "./schemas/cost-books";
import {
  costBudgetSchema,
  costBudgetStatusQuerySchema,
  costBudgetStatusSchema,
  createCostBudgetRequestSchema,
  listCostBudgetsResponseSchema,
  updateCostBudgetRequestSchema,
} from "./schemas/cost-budgets";
import {
  costForecastChoiceSchema,
  costForecastSchema,
  setCostForecastChoiceRequestSchema,
} from "./schemas/cost-forecast";
import {
  costRecurrenceSchema,
  createCostRecurrenceRequestSchema,
  listCostRecurrencesQuerySchema,
  listCostRecurrencesResponseSchema,
  runCostRecurrenceResultSchema,
  updateCostRecurrenceRequestSchema,
} from "./schemas/cost-recurrences";
import {
  costTagSchema,
  createCostTagRequestSchema,
  listCostTagsResponseSchema,
  updateCostTagRequestSchema,
} from "./schemas/cost-tags";
import {
  createSettlementRequestSchema,
  listSettlementsQuerySchema,
  listSettlementsResponseSchema,
  settlementSchema,
  updateSettlementRequestSchema,
} from "./schemas/settlements";
import {
  acceptFinanceSuggestionRequestSchema,
  acceptFinanceSuggestionResponseSchema,
  financeMatchesQuerySchema,
  financeMatchesResponseSchema,
  financeSyncResponseSchema,
  listFinanceAccountsResponseSchema,
  listFinanceCategoriesResponseSchema,
  listFinanceSuggestionsQuerySchema,
  listFinanceSuggestionsResponseSchema,
  financeSuggestionSchema,
} from "./schemas/finance";
import {
  assetInsurancePoliciesQuerySchema,
  createInsurancePolicyRequestSchema,
  insurancePolicySchema,
  listInsurancePoliciesQuerySchema,
  listInsurancePoliciesResponseSchema,
  updateInsurancePolicyRequestSchema,
} from "./schemas/insurance";
import {
  assetNoteSchema,
  assetNoteToDefectResponseSchema,
  createAssetNoteRequestSchema,
  listAssetNotesQuerySchema,
  listAssetNotesResponseSchema,
  updateAssetNoteRequestSchema,
} from "./schemas/asset-notes";
import {
  appointmentSchema,
  completeAppointmentRequestSchema,
  completeAppointmentResponseSchema,
  createAppointmentRequestSchema,
  listAppointmentsQuerySchema,
  listAppointmentsResponseSchema,
  updateAppointmentRequestSchema,
} from "./schemas/appointments";

const DOCUMENT_CONTENT_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
  "image/tiff",
  "text/plain",
  "application/octet-stream",
] as const;

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/**
 * Who may call an endpoint: `session` = browser cookie only, `bearer` = API
 * token only, `both` = either, `public` = anyone.
 */
export type AuthMode = "session" | "bearer" | "both" | "public";

export type ParamsSchema = z.ZodObject;
export type SuccessStatus = 200 | 201 | 202 | 204;

export const DEFAULT_MAX_BODY_BYTES = 256 * 1024;
/** Request body limit of the markdown endpoints (the source is capped at 200 KB; JSON escaping adds some). */
export const MAX_MARKDOWN_REQUEST_BYTES = 512 * 1024;

/**
 * `json` endpoints answer with the `response` schema. `binary` endpoints stream a file: the
 * handler returns a `Response`, `response` is only a placeholder and `contentTypes` lists what
 * the endpoint can send (OpenAPI documents the body as `string`/`binary` under each type).
 */
export type ResponseType = "json" | "binary";

/** A response header an endpoint documents. */
export interface ResponseHeaderDef {
  description: string;
  /** Default `string`. */
  type?: "string" | "integer";
}

export interface EndpointDef<
  A extends AuthMode,
  P extends ParamsSchema | undefined,
  Q extends ParamsSchema | undefined,
  B extends z.ZodType | undefined,
  R extends z.ZodType,
  T extends ResponseType = "json",
> {
  /** Stable camelCase identifier; also the OpenAPI operationId and the key in `endpoints`. */
  id: string;
  method: HttpMethod;
  /** `/api/v1/tokens/{id}`: every `{name}` must be a key of `params`. */
  path: string;
  summary: string;
  description?: string;
  tags: readonly string[];
  auth: A;
  /** Scopes the caller needs (all of them); `[]` = any authenticated caller. */
  scopes: readonly Scope[];
  params?: P;
  query?: Q;
  body?: B;
  /** `multipart` bodies are parsed as form data; everything else is JSON. */
  bodyType?: "json" | "multipart";
  response: R;
  responseType?: T;
  /** Binary endpoints: the content types the response can have. */
  contentTypes?: readonly string[];
  /** Binary endpoints: response headers beyond the usual ones that clients may read (name -> what it says), documented in OpenAPI. */
  responseHeaders?: Readonly<Record<string, ResponseHeaderDef>>;
  /** Success status; `204` endpoints use `emptySchema` and return no body. Default 200. */
  status?: SuccessStatus;
  /** Extra error codes the handler can raise (beyond those every endpoint can). */
  errors?: readonly ErrorCode[];
  /** The endpoint starts a cookie session; CSRF-checked even though the caller is anonymous. */
  setsSession?: boolean;
  maxBodyBytes?: number;
  /** `error.details` of the 413 when the request body is larger than `maxBodyBytes`; none when left out. */
  tooLargeDetails?: Readonly<Record<string, unknown>>;
  /**
   * Whether the endpoint takes the `Idempotency-Key` header. By default every POST that answers JSON to an authenticated
   * caller does. `false` opts out one where no key belongs: where the answer holds a secret (a password, a token or an
   * address that is shown once, which must not be stored again), where a repeat must run again (a connection test, a sync,
   * a revocation, a booking that is due now) or where nothing is written (a preview). Only a POST can take it.
   */
  idempotencyKey?: boolean;
}

export interface Endpoint<
  A extends AuthMode = AuthMode,
  P extends ParamsSchema | undefined = ParamsSchema | undefined,
  Q extends ParamsSchema | undefined = ParamsSchema | undefined,
  B extends z.ZodType | undefined = z.ZodType | undefined,
  R extends z.ZodType = z.ZodType,
  T extends ResponseType = ResponseType,
> {
  readonly id: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly summary: string;
  readonly description?: string;
  readonly tags: readonly string[];
  readonly auth: A;
  readonly scopes: readonly Scope[];
  readonly params: P;
  readonly query: Q;
  readonly body: B;
  readonly bodyType: "json" | "multipart";
  readonly response: R;
  readonly responseType: T;
  readonly contentTypes: readonly string[];
  readonly responseHeaders: Readonly<Record<string, ResponseHeaderDef>>;
  readonly status: SuccessStatus;
  readonly errors: readonly ErrorCode[];
  readonly setsSession: boolean;
  readonly maxBodyBytes: number;
  readonly tooLargeDetails?: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: boolean;
}

export type AnyEndpoint = Endpoint;

export function pathParamNames(path: string): string[] {
  return [...path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]);
}

export function defineEndpoint<
  const A extends AuthMode,
  P extends ParamsSchema | undefined = undefined,
  Q extends ParamsSchema | undefined = undefined,
  B extends z.ZodType | undefined = undefined,
  R extends z.ZodType = z.ZodType,
  const T extends ResponseType = "json",
>(def: EndpointDef<A, P, Q, B, R, T>): Endpoint<A, P, Q, B, R, T> {
  if (!VERSIONED_API_PATH.test(def.path)) {
    throw new Error(
      `${def.id}: path must start with /api/v1/ or a later version`,
    );
  }
  const names = pathParamNames(def.path).sort();
  const keys = Object.keys(def.params?.shape ?? {}).sort();
  if (names.join() !== keys.join()) {
    throw new Error(
      `${def.id}: path parameters (${names.join(", ")}) must match the params schema (${keys.join(", ")})`,
    );
  }
  if (def.body && (def.method === "GET" || def.method === "DELETE")) {
    throw new Error(`${def.id}: ${def.method} endpoints cannot have a body`);
  }
  if (
    def.idempotencyKey === true &&
    (def.method !== "POST" ||
      def.auth === "public" ||
      def.responseType === "binary")
  ) {
    throw new Error(
      `${def.id}: only a POST that an authenticated caller makes and that answers JSON can take an Idempotency-Key`,
    );
  }
  const status = def.status ?? 200;
  if (def.responseType === "binary") {
    if (def.method !== "GET" && def.method !== "POST") {
      throw new Error(`${def.id}: binary endpoints must be GET or POST`);
    }
    if (!def.contentTypes || def.contentTypes.length === 0) {
      throw new Error(`${def.id}: binary endpoints must list contentTypes`);
    }
  }
  return {
    id: def.id,
    method: def.method,
    path: def.path,
    summary: def.summary,
    description: def.description,
    tags: def.tags,
    auth: def.auth,
    scopes: def.scopes,
    params: def.params as P,
    query: def.query as Q,
    body: def.body as B,
    bodyType: def.bodyType ?? "json",
    response: def.response,
    responseType: (def.responseType ?? "json") as T,
    contentTypes: def.contentTypes ?? [],
    responseHeaders: def.responseHeaders ?? {},
    status,
    errors: def.errors ?? [],
    setsSession: def.setsSession ?? false,
    maxBodyBytes: def.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    ...(def.tooLargeDetails ? { tooLargeDetails: def.tooLargeDetails } : {}),
    idempotencyKey:
      def.idempotencyKey ??
      (def.method === "POST" &&
        def.auth !== "public" &&
        def.responseType !== "binary"),
  };
}

/**
 * The rule for everything under `/assets/{id}` that only a vehicle has (details, statistics, odometer
 * readings, fuel log, tire sets), stated in each description so it reaches the OpenAPI document.
 */
const VEHICLE_ONLY_READ =
  "Only a vehicle has this: 404 `not_found` for an asset of another kind, as for a missing asset.";
const VEHICLE_ONLY_WRITE =
  "Only a vehicle can take this: 400 `invalid_request` for an asset of another kind, 404 `not_found` for a missing asset.";

/**
 * Said by every endpoint that writes an odometer reading, with the request field the value is reported
 * on: the 400 for a reading that is out of order carries a machine-readable reason (see
 * `odometerRefusalDetailsSchema`), so no client reads the message.
 */
function odometerRefusal(field: string): string {
  return `A reading below the one before its date or above the one after it is a 400 on the value field (\`${field}\` here) whose \`details\` carry \`code\` (\`lower_than_previous\` or \`higher_than_next\`), \`field\` and \`reading\` (\`{value, date}\` of the neighbouring reading in the way) besides the English field error; no such code for any other problem.`;
}

/** Said by every endpoint that changes how a person signs in. */
const CONFIRM_PASSWORD =
  "Needs the current password; a wrong one is a field error on `currentPassword` and counts against the failed-password budget of sign-in.";

/** Said by both endpoints that take a username and a password. */
const SECOND_FACTOR =
  "When the account has two-step sign-in and the password is right, a missing `code` is a 400 `invalid_request` with `details.code` `second_factor_required`, and a wrong, expired or used one `second_factor_invalid` (10 wrong codes an hour per account, then 429). A client without a field for the code sends its six digits right behind the password.";

export const endpoints = {
  health: defineEndpoint({
    id: "health",
    method: "GET",
    path: "/api/v1/health",
    summary: "Liveness probe",
    tags: ["system"],
    auth: "public",
    scopes: [],
    response: healthResponseSchema,
  }),

  openapi: defineEndpoint({
    id: "openapi",
    method: "GET",
    path: "/api/v1/openapi.json",
    summary: "OpenAPI document of this API",
    tags: ["system"],
    auth: "public",
    scopes: [],
    response: openApiDocumentSchema,
  }),

  mcp: defineEndpoint({
    id: "mcp",
    method: "POST",
    path: MCP_PATH,
    summary: "MCP server (Streamable HTTP, stateless)",
    description:
      "The Model Context Protocol server of hauswart, for Claude Code and other MCP clients: `claude mcp add --transport http hauswart <address>/api/v1/mcp --header \"Authorization: Bearer hw_...\"`. Every POST carries one JSON-RPC message and is answered on its own (no session; the `Mcp-Session-Id` header is not used) with `application/json`; a notification is answered with 202 and no body. GET and DELETE are 405. The tools run through this API with the caller's token, so they offer what its scopes allow and completions are attributed to the token's kind. A request with an `Origin` header other than the app's own is refused with 403 `csrf_failed` (DNS rebinding); clients that are not browsers send none. Protocol and tools: mcp/README.md.",
    tags: ["mcp"],
    auth: "bearer",
    scopes: ["read"],
    body: mcpRequestSchema,
    maxBodyBytes: MAX_MARKDOWN_REQUEST_BYTES,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: ["application/json"],
    errors: ["csrf_failed"],
  }),

  setupStatus: defineEndpoint({
    id: "setupStatus",
    method: "GET",
    path: "/api/v1/setup",
    summary: "Whether first-run setup is still open",
    description:
      "`needsSetup` is true until the first administrator account exists. `tokenRequired` is true while setup is open and the server was started with `HAUSWART_SETUP_TOKEN`: the setup request must then carry `setupToken`.",
    tags: ["setup"],
    auth: "public",
    scopes: [],
    response: setupStatusSchema,
  }),

  setup: defineEndpoint({
    id: "setup",
    method: "POST",
    path: "/api/v1/setup",
    summary: "Create the first administrator and sign in",
    description:
      "Only works while no user exists (409 `setup_complete` afterwards). When the server runs with `HAUSWART_SETUP_TOKEN`, `setupToken` must match it (403 `forbidden`). Starts a browser session (sets the session cookie).",
    tags: ["setup"],
    auth: "public",
    scopes: [],
    setsSession: true,
    body: setupRequestSchema,
    response: userEnvelopeSchema,
    status: 201,
    errors: ["setup_complete", "forbidden"],
  }),

  authLogin: defineEndpoint({
    id: "authLogin",
    method: "POST",
    path: "/api/v1/auth/login",
    summary: "Sign in with a username and password",
    description: `Starts a browser session (sets the session cookie). Failed attempts are rate limited per user and client address. ${SECOND_FACTOR}`,
    tags: ["auth"],
    auth: "public",
    scopes: [],
    setsSession: true,
    body: loginRequestSchema,
    response: userEnvelopeSchema,
    errors: ["invalid_credentials"],
  }),

  authPasskeyOptions: defineEndpoint({
    id: "authPasskeyOptions",
    method: "POST",
    path: "/api/v1/auth/passkey/options",
    summary: "Start a sign-in with a passkey",
    description:
      "What the browser needs to ask for a passkey of this server's address. Good for one sign-in within 5 minutes.",
    tags: ["auth"],
    auth: "public",
    scopes: [],
    response: passkeyRequestOptionsSchema,
  }),

  authPasskey: defineEndpoint({
    id: "authPasskey",
    method: "POST",
    path: "/api/v1/auth/passkey",
    summary: "Sign in with a passkey",
    description:
      "Starts a browser session (sets the session cookie) with the browser's answer to `POST /auth/passkey/options`. No username, password or code is needed, also for an account with two-step sign-in: unlocking the device is the second factor. An unknown passkey, a wrong signature or an expired start is a 401 `invalid_credentials`.",
    tags: ["auth"],
    auth: "public",
    scopes: [],
    setsSession: true,
    body: passkeySignInRequestSchema,
    response: userEnvelopeSchema,
    errors: ["invalid_credentials"],
  }),

  authLogout: defineEndpoint({
    id: "authLogout",
    method: "POST",
    path: "/api/v1/auth/logout",
    summary: "End the current browser session",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    response: emptySchema,
    status: 204,
    idempotencyKey: false,
  }),

  authMe: defineEndpoint({
    id: "authMe",
    method: "GET",
    path: "/api/v1/auth/me",
    summary:
      "The calling user, how they authenticated and their effective scopes",
    tags: ["auth"],
    auth: "both",
    scopes: [],
    response: meResponseSchema,
  }),

  authUpdateMe: defineEndpoint({
    id: "authUpdateMe",
    method: "PATCH",
    path: "/api/v1/auth/me",
    summary: "Update the calling user's display name or language",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: updateMeRequestSchema,
    response: userEnvelopeSchema,
  }),

  authChangePassword: defineEndpoint({
    id: "authChangePassword",
    method: "POST",
    path: "/api/v1/me/password",
    summary: "Change the calling user's own password",
    description:
      "Needs the current password; a wrong one is a 400 field error on `currentPassword` (never 401, which would read as an expired session) and counts against the same failed-password budget as sign-in, so repeated guesses end in 429 with `Retry-After`. The new password follows the rules of setup and the administrator's reset (10 to 256 characters) and must differ from the current one. Every other browser session of the user ends; the session that made the call stays. API tokens stay valid (unlike an administrator's reset, which revokes them): revoke them with `DELETE /api/v1/tokens/{id}` when the password changed because of a leak.",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: changePasswordRequestSchema,
    response: emptySchema,
    status: 204,
    errors: ["rate_limited"],
    idempotencyKey: false,
  }),

  meSecurity: defineEndpoint({
    id: "meSecurity",
    method: "GET",
    path: "/api/v1/me/security",
    summary: "Two-step sign-in and passkeys of the calling user",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    response: securitySchema,
  }),

  twoFactorSetup: defineEndpoint({
    id: "twoFactorSetup",
    method: "POST",
    path: "/api/v1/me/two-factor/setup",
    summary: "Create a secret for an authenticator app",
    description: `Nothing changes at sign-in until \`POST /me/two-factor/enable\` gets a code made with it. Asking again replaces the secret; 409 when two-step sign-in is already on. ${CONFIRM_PASSWORD}`,
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: confirmPasswordRequestSchema,
    response: twoFactorSetupSchema,
    errors: ["conflict", "rate_limited"],
    idempotencyKey: false,
  }),

  twoFactorEnable: defineEndpoint({
    id: "twoFactorEnable",
    method: "POST",
    path: "/api/v1/me/two-factor/enable",
    summary: "Turn two-step sign-in on",
    description:
      "Takes a code of the app that got the secret (a wrong one is a field error on `code`) and answers with ten recovery codes, shown once. From then on a sign-in with the password needs a code. Sessions and API tokens stay valid.",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: enableTwoFactorRequestSchema,
    response: recoveryCodesSchema,
    errors: ["conflict"],
    idempotencyKey: false,
  }),

  twoFactorDisable: defineEndpoint({
    id: "twoFactorDisable",
    method: "POST",
    path: "/api/v1/me/two-factor/disable",
    summary: "Turn two-step sign-in off",
    description: `Deletes the secret and the recovery codes. ${CONFIRM_PASSWORD}`,
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: confirmPasswordRequestSchema,
    response: emptySchema,
    status: 204,
    errors: ["rate_limited"],
    idempotencyKey: false,
  }),

  twoFactorRecoveryCodes: defineEndpoint({
    id: "twoFactorRecoveryCodes",
    method: "POST",
    path: "/api/v1/me/two-factor/recovery-codes",
    summary: "Replace the recovery codes",
    description: `The old ones stop working. 409 when two-step sign-in is off. ${CONFIRM_PASSWORD}`,
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: confirmPasswordRequestSchema,
    response: recoveryCodesSchema,
    errors: ["conflict", "rate_limited"],
    idempotencyKey: false,
  }),

  passkeysOptions: defineEndpoint({
    id: "passkeysOptions",
    method: "POST",
    path: "/api/v1/me/passkeys/options",
    summary: "Start adding a passkey",
    description: `What the browser needs to create one for this server's address. Good for one passkey within 5 minutes. ${CONFIRM_PASSWORD}`,
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: confirmPasswordRequestSchema,
    response: passkeyCreationOptionsSchema,
    errors: ["rate_limited"],
    idempotencyKey: false,
  }),

  passkeysCreate: defineEndpoint({
    id: "passkeysCreate",
    method: "POST",
    path: "/api/v1/me/passkeys",
    summary: "Add a passkey",
    description:
      "Takes the browser's answer to `POST /me/passkeys/options`. One that cannot be verified, or that comes too late, is a field error on `credential`. At most 20 per person (409).",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    body: createPasskeyRequestSchema,
    response: passkeySchema,
    status: 201,
    errors: ["conflict"],
  }),

  passkeysDelete: defineEndpoint({
    id: "passkeysDelete",
    method: "DELETE",
    path: "/api/v1/me/passkeys/{id}",
    summary: "Remove one of the calling user's passkeys",
    description: "Other users' passkeys are not visible: 404.",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  authToken: defineEndpoint({
    id: "authToken",
    method: "POST",
    path: "/api/v1/auth/token",
    summary: "Exchange a username and password for a device token",
    description: `Issues a \`mobile\` bearer token (scopes read, write, docs:write, costs:write; valid for 90 days, and for 90 days again whenever it is used; \`GET /auth/me\` says when it ends). The token is shown once. Failed attempts share the login rate limit. ${SECOND_FACTOR}`,
    tags: ["auth"],
    auth: "public",
    scopes: [],
    body: tokenRequestSchema,
    response: tokenResponseSchema,
    status: 201,
    errors: ["invalid_credentials"],
  }),

  authSignInCode: defineEndpoint({
    id: "authSignInCode",
    method: "POST",
    path: "/api/v1/auth/sign-in-code",
    summary: "Create a one-time code that signs a phone in",
    description:
      "For the QR code under Settings, Devices: the app that scans it exchanges the code for a device token of the calling user (`POST /auth/token/code`). The code works once and for 5 minutes. A new one replaces the previous one of the same browser session, and it ends with that session.",
    tags: ["auth"],
    auth: "session",
    scopes: [],
    response: signInCodeResponseSchema,
    status: 201,
    idempotencyKey: false,
  }),

  authTokenFromCode: defineEndpoint({
    id: "authTokenFromCode",
    method: "POST",
    path: "/api/v1/auth/token/code",
    summary: "Exchange a one-time sign-in code for a device token",
    description:
      "Issues the same `mobile` token as `POST /auth/token`, for the user who created the code (`POST /auth/sign-in-code`). An unknown, used or expired code is a 401 `invalid_credentials`.",
    tags: ["auth"],
    auth: "public",
    scopes: [],
    body: tokenFromCodeRequestSchema,
    response: tokenResponseSchema,
    status: 201,
    errors: ["invalid_credentials"],
  }),

  authRevokeToken: defineEndpoint({
    id: "authRevokeToken",
    method: "DELETE",
    path: "/api/v1/auth/token",
    summary: "Revoke the token used for this request",
    tags: ["auth"],
    auth: "bearer",
    scopes: [],
    response: emptySchema,
    status: 204,
  }),

  tokensList: defineEndpoint({
    id: "tokensList",
    method: "GET",
    path: "/api/v1/tokens",
    summary: "List the calling user's API tokens",
    description: "Never includes token values or hashes.",
    tags: ["tokens"],
    auth: "session",
    scopes: [],
    response: listTokensResponseSchema,
  }),

  tokensCreate: defineEndpoint({
    id: "tokensCreate",
    method: "POST",
    path: "/api/v1/tokens",
    summary: "Create an API token for an integration",
    description:
      "The plaintext token is in the response and never shown again. Scopes cannot exceed the caller's own.",
    tags: ["tokens"],
    auth: "session",
    scopes: [],
    body: createTokenRequestSchema,
    response: createdTokenSchema,
    status: 201,
    idempotencyKey: false,
  }),

  tokensRevoke: defineEndpoint({
    id: "tokensRevoke",
    method: "DELETE",
    path: "/api/v1/tokens/{id}",
    summary: "Revoke one of the calling user's API tokens",
    description: "Other users' tokens are not visible: 404.",
    tags: ["tokens"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  usersList: defineEndpoint({
    id: "usersList",
    method: "GET",
    path: "/api/v1/users",
    summary: "List all users",
    tags: ["users"],
    auth: "session",
    scopes: ["admin"],
    response: listUsersResponseSchema,
  }),

  usersCreate: defineEndpoint({
    id: "usersCreate",
    method: "POST",
    path: "/api/v1/users",
    summary: "Create a user",
    tags: ["users"],
    auth: "session",
    scopes: ["admin"],
    body: createUserRequestSchema,
    response: adminUserEnvelopeSchema,
    status: 201,
    errors: ["conflict"],
    idempotencyKey: false,
  }),

  usersUpdate: defineEndpoint({
    id: "usersUpdate",
    method: "PATCH",
    path: "/api/v1/users/{id}",
    summary: "Change a user's role, name, cost share or password",
    description:
      "A password reset ends the user's sessions and revokes all of their live API tokens. Demoting an administrator revokes their tokens that hold the `admin` scope. The last administrator cannot be demoted.",
    tags: ["users"],
    auth: "session",
    scopes: ["admin"],
    params: idParamsSchema,
    body: updateUserRequestSchema,
    response: adminUserEnvelopeSchema,
    errors: ["not_found", "conflict"],
  }),

  roomsList: defineEndpoint({
    id: "roomsList",
    method: "GET",
    path: "/api/v1/rooms",
    summary: "List rooms",
    tags: ["rooms"],
    auth: "both",
    scopes: ["read"],
    query: listRoomsQuerySchema,
    response: listRoomsResponseSchema,
  }),

  roomsCreate: defineEndpoint({
    id: "roomsCreate",
    method: "POST",
    path: "/api/v1/rooms",
    summary: "Create a room",
    description: "The slug is derived from the name unless given.",
    tags: ["rooms"],
    auth: "both",
    scopes: ["write"],
    body: createRoomRequestSchema,
    response: roomSchema,
    status: 201,
    errors: ["conflict"],
  }),

  roomsGet: defineEndpoint({
    id: "roomsGet",
    method: "GET",
    path: "/api/v1/rooms/{id}",
    summary: "Get a room",
    tags: ["rooms"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: roomSchema,
    errors: ["not_found"],
  }),

  roomsUpdate: defineEndpoint({
    id: "roomsUpdate",
    method: "PATCH",
    path: "/api/v1/rooms/{id}",
    summary: "Update a room",
    tags: ["rooms"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateRoomRequestSchema,
    response: roomSchema,
    errors: ["not_found", "conflict"],
  }),

  roomsImportAreas: defineEndpoint({
    id: "roomsImportAreas",
    method: "POST",
    path: "/api/v1/rooms/import-areas",
    summary: "Take over areas of the connected system as rooms",
    description:
      "Takes ids from `GET /integrations/{kind}/areas`. Per area, in one transaction: a room that already stores the area id is left alone (`unchanged`); an unlinked room with the same name takes the area id instead of a duplicate (`linked`); otherwise a room named like the area is created (`created`) with the area id in `haAreaId`. An area the system no longer lists answers `not_found` and changes nothing. Repeating the call changes nothing more, and renaming the area later never touches the room. 404 without a connection or for a kind without areas; 502 `upstream_error` when the system does not answer.",
    tags: ["rooms"],
    auth: "both",
    scopes: ["write"],
    body: importRoomAreasRequestSchema,
    response: importRoomAreasResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  roomsDelete: defineEndpoint({
    id: "roomsDelete",
    method: "DELETE",
    path: "/api/v1/rooms/{id}",
    summary: "Delete a room",
    description: "Assets and tasks in the room stay and lose their room.",
    tags: ["rooms"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  floorPlansList: defineEndpoint({
    id: "floorPlansList",
    method: "GET",
    path: "/api/v1/floor-plans",
    summary: "List floor plans",
    description:
      "Every plan (a level of the home) whole: its rooms with their shapes and the assets that stand in them. An asset is listed where it was placed only while it belongs to that room and is not archived.",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["read"],
    query: listFloorPlansQuerySchema,
    response: listFloorPlansResponseSchema,
  }),

  floorPlansGet: defineEndpoint({
    id: "floorPlansGet",
    method: "GET",
    path: "/api/v1/floor-plans/{id}",
    summary: "Get a floor plan",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: floorPlanSchema,
    errors: ["not_found"],
  }),

  floorPlansSaveScan: defineEndpoint({
    id: "floorPlansSaveScan",
    method: "POST",
    path: "/api/v1/floor-plans/scan",
    summary: "Store scanned rooms",
    description:
      "Adds the rooms a scan measured to a plan (`planId`), or to a new one (`name`), in one transaction. Per room: `roomId` or `newRoom` says which room it is (neither: a shape without a room). A room that is on a plan already gets the new shape and moves to this plan; assets that stood in it keep their places, brought back onto the floor when the new shape is smaller. `assets` are the devices to place, existing ones or new ones to create; a placed asset moves to the room it stands in. Places off the floor are moved to its edge. Unknown rooms and assets, and vehicles, are a 400 and nothing is stored.",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["write"],
    body: saveFloorPlanScanRequestSchema,
    maxBodyBytes: FLOOR_PLAN_MAX_REQUEST_BYTES,
    response: floorPlanSchema,
    status: 201,
    errors: ["not_found"],
  }),

  floorPlansUpdate: defineEndpoint({
    id: "floorPlansUpdate",
    method: "PATCH",
    path: "/api/v1/floor-plans/{id}",
    summary: "Rename or sort a floor plan",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateFloorPlanRequestSchema,
    response: floorPlanSchema,
    errors: ["not_found"],
  }),

  floorPlansDelete: defineEndpoint({
    id: "floorPlansDelete",
    method: "DELETE",
    path: "/api/v1/floor-plans/{id}",
    summary: "Delete a floor plan",
    description:
      "The shapes and the places of the assets go with it; rooms and assets stay.",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  floorPlanRoomsUpdate: defineEndpoint({
    id: "floorPlanRoomsUpdate",
    method: "PATCH",
    path: "/api/v1/floor-plans/{id}/rooms/{planRoomId}",
    summary: "Move, turn or assign a room on a floor plan",
    description:
      "`x`, `y` and `rotation` move the shape with everything in it. `roomId` says which room the shape stands for (null: none); the assets that stand in it move to that room. 409 `conflict` with `details.code` `room_on_plan` when the room has a shape already.",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["write"],
    params: floorPlanRoomParamsSchema,
    body: updateFloorPlanRoomRequestSchema,
    response: floorPlanRoomSchema,
    errors: ["not_found", "conflict"],
  }),

  floorPlanRoomsDelete: defineEndpoint({
    id: "floorPlanRoomsDelete",
    method: "DELETE",
    path: "/api/v1/floor-plans/{id}/rooms/{planRoomId}",
    summary: "Take a room off a floor plan",
    description:
      "The shape and the places in it are deleted; the room and its assets stay.",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["write"],
    params: floorPlanRoomParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  floorPlanAssetsPlace: defineEndpoint({
    id: "floorPlanAssetsPlace",
    method: "PUT",
    path: "/api/v1/assets/{id}/floor-plan-place",
    summary: "Place an asset on a floor plan",
    description:
      "`x` and `y` are in the system of the shape (`planRoomId`); a point off the floor is moved to its edge. The asset leaves the place it had and moves to the room the shape stands for. A vehicle is a 400.",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: placeAssetRequestSchema,
    response: floorPlanAssetSchema,
    errors: ["not_found"],
  }),

  floorPlanAssetsRemove: defineEndpoint({
    id: "floorPlanAssetsRemove",
    method: "DELETE",
    path: "/api/v1/assets/{id}/floor-plan-place",
    summary: "Take an asset off the floor plan",
    description: "The asset stays in its room.",
    tags: ["floor-plans"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  assetsList: defineEndpoint({
    id: "assetsList",
    method: "GET",
    path: "/api/v1/assets",
    summary: "List assets (devices, plants, fixtures)",
    description:
      "Filter by kind, room, the vehicle an asset belongs to (`parentAssetId`: its accessories) or a search text (name, manufacturer, model, category, species, serial number, barcode and, for a vehicle, its plate: case, spaces, dots and dashes do not matter, so `zh 000.000` finds `ZH 000000`). Archived assets are left out unless includeArchived=true.",
    tags: ["assets"],
    auth: "both",
    scopes: ["read"],
    query: listAssetsQuerySchema,
    response: listAssetsResponseSchema,
  }),

  assetsCreate: defineEndpoint({
    id: "assetsCreate",
    method: "POST",
    path: "/api/v1/assets",
    summary: "Create an asset",
    description:
      "Gets a random qrSlug for QR deep links. The slug is derived from the name unless given. `parentAssetId` links the asset to the vehicle it belongs to (a roof box, a child seat): the vehicle must exist and be of kind `vehicle`, and a vehicle itself has no parent; otherwise 400 with a field error on `parentAssetId`.",
    tags: ["assets"],
    auth: "both",
    scopes: ["write"],
    body: createAssetRequestSchema,
    response: assetSchema,
    status: 201,
    errors: ["conflict"],
  }),

  assetsByQr: defineEndpoint({
    id: "assetsByQr",
    method: "GET",
    path: "/api/v1/assets/by-qr/{qrSlug}",
    summary: "Look up an asset by its QR slug",
    tags: ["assets"],
    auth: "both",
    scopes: ["read"],
    params: assetByQrParamsSchema,
    response: assetSchema,
    errors: ["not_found"],
  }),

  assetsGet: defineEndpoint({
    id: "assetsGet",
    method: "GET",
    path: "/api/v1/assets/{id}",
    summary: "Get an asset",
    tags: ["assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: assetSchema,
    errors: ["not_found"],
  }),

  assetsUpdate: defineEndpoint({
    id: "assetsUpdate",
    method: "PATCH",
    path: "/api/v1/assets/{id}",
    summary: "Update or archive an asset",
    description:
      "Set archived to true to archive, false to restore. A vehicle that holds saved details, odometer readings, tire sets or accessories cannot change its kind: 400 with a field error on `kind` until they are removed or unlinked (details saved with nothing in them do not count). `parentAssetId` links the asset to the vehicle it belongs to, or unlinks it with null: the vehicle must exist and be of kind `vehicle`, an asset is not its own parent and a vehicle has none (also not by making a linked asset a vehicle without unlinking it, which is a field error on `kind`); otherwise 400 with a field error on `parentAssetId`. An archived vehicle is a valid parent.",
    tags: ["assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateAssetRequestSchema,
    response: assetSchema,
    errors: ["not_found", "conflict"],
  }),

  assetsDelete: defineEndpoint({
    id: "assetsDelete",
    method: "DELETE",
    path: "/api/v1/assets/{id}",
    summary: "Delete an asset",
    description:
      "Tasks of the asset stay and lose the link; so do the accessories of a vehicle, which stay as ordinary assets. Archive instead to keep it.",
    tags: ["assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  tasksList: defineEndpoint({
    id: "tasksList",
    method: "GET",
    path: "/api/v1/tasks",
    summary: "List tasks with their due state",
    description:
      "Ordered overdue first, then by due date. assignee=me or a user id matches the tasks that person is responsible for now (one of the fixed assignees, or the person whose turn it is in a rotation). hasSteps=true lists only the tasks that have steps telling how to do them, hasSteps=false only those without (every row carries `stepCount`). due=overdue, today or thisWeek (tomorrow to Sunday) lists the tasks the dashboard counts under that name, by the date a task is shown with.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["read"],
    query: listTasksQuerySchema,
    response: listTasksResponseSchema,
  }),

  tasksCreate: defineEndpoint({
    id: "tasksCreate",
    method: "POST",
    path: "/api/v1/tasks",
    summary: "Create a task",
    description:
      "The trigger is validated by the due-date engine; the first due date is computed before the response. With assignMode `fixed`, `assigneeUserIds` names the people who are jointly responsible (1 to 20, no duplicates, each a user; whoever completes the task completes it for all). `assigneeUserId` is the older single-person field: it counts only when `assigneeUserIds` is not sent, and when both are sent `assigneeUserIds` wins. Responses carry both, `assigneeUserId` being the first of the list.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    body: createTaskRequestSchema,
    response: taskSchema,
    status: 201,
    errors: ["conflict"],
  }),

  tasksPreview: defineEndpoint({
    id: "tasksPreview",
    method: "POST",
    path: "/api/v1/tasks/preview",
    summary: "Preview what a trigger would give",
    description:
      "Evaluates the trigger as if it had never been completed. Nothing is stored. POST for the body; needs only read access.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["read"],
    body: previewTaskRequestSchema,
    response: dueResultSchema,
    idempotencyKey: false,
  }),

  tasksGet: defineEndpoint({
    id: "tasksGet",
    method: "GET",
    path: "/api/v1/tasks/{id}",
    summary: "Get a task with preparations, steps and recent completions",
    description:
      "Besides the task: its preparations, the most recent completions, the `steps` that say how to do it (in order, each with the pictures attached to it) and `stepsSource`, where those steps come from. `stepsSource` is null when none was given, and when the file it named has been deleted and nothing else was said; otherwise it carries the `label`, the web `url` or the `attachment` (and `page` of it) of hauswart. If only the file is gone, `attachmentId`, `attachment` and `page` read as null.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: taskDetailSchema,
    errors: ["not_found"],
  }),

  tasksUpdate: defineEndpoint({
    id: "tasksUpdate",
    method: "PATCH",
    path: "/api/v1/tasks/{id}",
    summary: "Update or archive a task",
    description:
      "Re-evaluates the task. archived=true archives, false restores. `assigneeUserIds` replaces the fixed assignees as a whole (see `POST /tasks`; `assigneeUserIds` wins over `assigneeUserId` when both are sent). Sent alone, `assigneeUserId` sets one assignee, except that naming the first assignee of a task that already has several leaves them all in place, so a client that knows one assignee can save the rest of the task without removing the others.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateTaskRequestSchema,
    response: taskSchema,
    errors: ["not_found"],
  }),

  tasksDelete: defineEndpoint({
    id: "tasksDelete",
    method: "DELETE",
    path: "/api/v1/tasks/{id}",
    summary: "Delete a task",
    description:
      "Removes the task with its completions, preparations, steps (and the pictures attached to them) and notifications. Archive instead to keep the history.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  tasksStepsPut: defineEndpoint({
    id: "tasksStepsPut",
    method: "PUT",
    path: "/api/v1/tasks/{id}/steps",
    summary: "Replace the steps that say how to do a task",
    description:
      "Replaces the whole list in one transaction: `steps` is the new list in order (at most 30; send `[]` to remove them all). A step with the `id` of one of this task's steps keeps its id, its pictures and its creation time and takes the new `title` (one line, at most 200 characters), `body` (plain text, at most 2000, default empty) and place; a step without an `id` is new; a step of the task that the list leaves out is deleted together with its pictures. An `id` that is not a step of this task, or the same `id` twice, is a 400 on `steps`. Pictures are attachments of the owner type `task_step` with the step's id as `ownerId`: upload them with `POST /attachments` (or `POST /attachments/from-url`) after the step exists, and they come back in `images` in upload order. `source` says where the steps come from: left out it is unchanged, `null` removes it, an object replaces it entirely: `label` (at most 200 characters), then either `url` (http or https, at most 2000 characters, no user name or password) or `attachmentId` (a file of hauswart that exists, else a 400 on `source`; typically the manual attached to the device) with an optional `page` (1 to 9999, only together with `attachmentId`); `url` and `attachmentId` exclude each other and an object with nothing in it is a 400 (use `null`). Answers the steps, the resolved source and `stepCount` as `GET /tasks/{id}` carries them. Archived tasks can be edited. The task itself is not touched: it is not re-evaluated and its `updatedAt` stays. 404 for a missing task.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: putTaskStepsRequestSchema,
    response: taskStepsSchema,
    errors: ["not_found"],
  }),

  tasksComplete: defineEndpoint({
    id: "tasksComplete",
    method: "POST",
    path: "/api/v1/tasks/{id}/complete",
    summary: "Mark a task done",
    description: `Returns the completion and the re-evaluated task. A repeated idempotencyKey returns the first completion with status 200. So does an occurrence that is done already while the task still shows it (a one-off, warranty or bill task, a condition that holds on): it takes no second completion, the answer is the one that settled it, with alreadySettled true. With a note or a serviceLog, which would be lost, that is a 409 with details.code already_settled. Undo the completion to record another one; what was skipped can still be completed. Browser sessions are attributed as manual (or qr when sent); API tokens by their kind (mcp, ha, otherwise api) and their source field is ignored. Linked spare parts are taken out of stock. With serviceLog the work is also logged on the task's asset (400 for a task without an asset); the entry comes back as serviceLog, and serviceLog.resolvedNoteIds resolves notes of that asset with it (undoing the completion reopens them, except a note that has become a defect meanwhile; another asset's note is a 400 and nothing is completed). The returned task is read after the entry was written, so its openNoteCount is current. A counterValue of a task that counts on a vehicle's odometer is a reading of it: ${odometerRefusal("counterValue")}`,
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: completeTaskRequestSchema,
    response: completeTaskResponseSchema,
    status: 201,
    errors: ["not_found", "conflict"],
  }),

  tasksSkip: defineEndpoint({
    id: "tasksSkip",
    method: "POST",
    path: "/api/v1/tasks/{id}/skip",
    summary: "Skip the current occurrence of a task",
    description:
      "Like complete, but recorded as skipped: the next occurrence follows without counting as done. An occurrence that is done or skipped already stays as it is (alreadySettled, as for complete).",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: skipTaskRequestSchema,
    response: completeTaskResponseSchema,
    status: 201,
    errors: ["not_found", "conflict"],
  }),

  tasksSnooze: defineEndpoint({
    id: "tasksSnooze",
    method: "POST",
    path: "/api/v1/tasks/{id}/snooze",
    summary: "Hide a task until a date",
    description:
      "until must be after today; null ends the snooze. Snoozed tasks send no notifications.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: snoozeTaskRequestSchema,
    response: taskSchema,
    errors: ["not_found"],
  }),

  preparationsList: defineEndpoint({
    id: "preparationsList",
    method: "GET",
    path: "/api/v1/tasks/{id}/preparations",
    summary: "List the preparations of a task",
    tags: ["tasks"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: listPreparationsResponseSchema,
    errors: ["not_found"],
  }),

  preparationsCreate: defineEndpoint({
    id: "preparationsCreate",
    method: "POST",
    path: "/api/v1/tasks/{id}/preparations",
    summary: "Add a preparation to a task",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: createPreparationRequestSchema,
    response: preparationSchema,
    status: 201,
    errors: ["not_found"],
  }),

  preparationsUpdate: defineEndpoint({
    id: "preparationsUpdate",
    method: "PATCH",
    path: "/api/v1/tasks/{id}/preparations/{prepId}",
    summary: "Update a preparation",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: preparationParamsSchema,
    body: updatePreparationRequestSchema,
    response: preparationSchema,
    errors: ["not_found"],
  }),

  preparationsDelete: defineEndpoint({
    id: "preparationsDelete",
    method: "DELETE",
    path: "/api/v1/tasks/{id}/preparations/{prepId}",
    summary: "Delete a preparation",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: preparationParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  preparationsComplete: defineEndpoint({
    id: "preparationsComplete",
    method: "POST",
    path: "/api/v1/tasks/{id}/preparations/{prepId}/complete",
    summary: "Tick off a preparation",
    description:
      "For the occurrence the task shows now unless occurrenceKey is given. Repeating it is not an error.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: preparationParamsSchema,
    body: completePreparationRequestSchema,
    response: preparationSchema,
    errors: ["not_found"],
  }),

  completionsList: defineEndpoint({
    id: "completionsList",
    method: "GET",
    path: "/api/v1/completions",
    summary: "Recent completions, newest first",
    tags: ["tasks"],
    auth: "both",
    scopes: ["read"],
    query: listCompletionsQuerySchema,
    response: listCompletionsResponseSchema,
  }),

  completionsUndo: defineEndpoint({
    id: "completionsUndo",
    method: "DELETE",
    path: "/api/v1/completions/{id}",
    summary: "Undo a completion",
    description:
      "Any household member may undo within 7 days of the completion being recorded; the task goes back to its previous due date. Notes that the service log entry written with the completion had resolved are open again (the entry stays in the log), except a note that has become a defect meanwhile: that stays resolved. Undoing twice is not an error.",
    tags: ["tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found", "conflict"],
  }),

  dashboard: defineEndpoint({
    id: "dashboard",
    method: "GET",
    path: "/api/v1/dashboard",
    summary: "Overview for the start page",
    description:
      "Overdue, today, this week, later (60 days) and signal-based tasks, relevant preparations and the last completions. openDefects: defects that need attention, by deadline. expiringWarranties: warranties ending within 90 days or ended at most 30 days ago. orderNow: parts to order now (same items as GET /parts/order-now). costsYearToDate: what the year has cost so far, all books together and per book (`byBook`; household currency, entries that count as an expense; the same numbers as GET /costs/summary), without any settlement. balances: where the caller stands across all books (`myBalanceMinor`, recorded payments included; positive means the others owe the caller) and the first three of the payments that would square everybody (`suggestedPaymentCount` says how many there are; each with `canRecord`, as in GET /costs/balances), read from the same ledger as GET /costs/balances. `balances` is null when they could not be worked out right now (the failure is logged by error name and code); the rest of the dashboard is still answered. budgetAlerts: how many budgets are over their amount (`exceeded`) or from 80 % up (`warning`) this month (monthly budgets) and this year (yearly ones), as `GET /costs/budgets/status` measures them, and the three most urgent in `top` (exceeded before warning, then the higher share used; each with its book, category, period, amount, spent, `percentUsed` and `state`). Household data, the same for every member; all zeros and an empty `top` while every budget is within its amount, and null, like `balances`, when it could not be worked out right now (logged as `dashboard.budget_alerts_failed`). A book with people outside the household counts in `costsYearToDate` by what the household's members bear of its entries and stays out of `balances` (it has balances of its own, `GET /costs/balances?bookId=`); an entry in another currency counts by its frozen conversion.",
    tags: ["dashboard"],
    auth: "both",
    scopes: ["read"],
    response: dashboardSchema,
  }),

  stats: defineEndpoint({
    id: "stats",
    method: "GET",
    path: "/api/v1/stats",
    summary: "Completions per person and category",
    description:
      "By completion date between from and to (default: the last 90 days, at most 800 days).",
    tags: ["dashboard"],
    auth: "both",
    scopes: ["read"],
    query: statsQuerySchema,
    response: statsSchema,
  }),

  notificationsList: defineEndpoint({
    id: "notificationsList",
    method: "GET",
    path: "/api/v1/notifications",
    summary: "The caller's notifications, newest first",
    description:
      "Own and household-wide notifications. Text is a message key plus params, rendered in the reader's language. A token of the kind `mobile` gets `notification_info` with the finished text (`message`) for a kind the released apps have no text for (`defect`).",
    tags: ["notifications"],
    auth: "both",
    scopes: ["read"],
    query: listNotificationsQuerySchema,
    response: listNotificationsResponseSchema,
  }),

  notificationsUnreadCount: defineEndpoint({
    id: "notificationsUnreadCount",
    method: "GET",
    path: "/api/v1/notifications/unread-count",
    summary: "Number of unread notifications",
    tags: ["notifications"],
    auth: "both",
    scopes: ["read"],
    response: unreadCountResponseSchema,
  }),

  notificationsReadAll: defineEndpoint({
    id: "notificationsReadAll",
    method: "POST",
    path: "/api/v1/notifications/read-all",
    summary: "Mark all notifications read",
    tags: ["notifications"],
    auth: "both",
    scopes: ["write"],
    response: readAllResponseSchema,
  }),

  notificationsRead: defineEndpoint({
    id: "notificationsRead",
    method: "POST",
    path: "/api/v1/notifications/{id}/read",
    summary: "Mark a notification read",
    description: "Other users' notifications are not visible: 404.",
    tags: ["notifications"],
    auth: "both",
    scopes: ["write"],
    params: notificationIdParamsSchema,
    response: notificationSchema,
    errors: ["not_found"],
  }),

  syncState: defineEndpoint({
    id: "syncState",
    method: "GET",
    path: "/api/v1/sync/state",
    summary: "Which parts of the data changed: one token per topic",
    description:
      "For a client that keeps a copy of the household's data: ask first, then read again only the topics whose token differs from the one it saved. `topics` maps each topic (`household`, `tasks`, `appointments`, `assets`, `rooms`, `contacts`, `defects`, `parts`, `costs`, `docs`, `documents`, `insurance`, `vehicles`, `notifications`, `floorPlans`) to an opaque token; only equality means anything. A token moves when a row behind the topic is added, changed or deleted, and, for the topics whose screens show something relative to the date (`tasks`, `assets`, `parts`, `costs`, `vehicles`), when the household's day changes (`today`). A topic covers the lists, details and worked-out numbers of that part of the data (the dashboard is the tasks, costs, defects and parts together) and the names of other rows its screens show (a task shows its device's name, so a renamed device moves the `tasks` token too). `notifications` and `documents` are the caller's own; every other topic is the same for every member. The token is a hash over the number of rows and the newest change time of each table behind the topic, so a change that leaves both as they were (a second edit within the same millisecond, a write that keeps the change time on purpose) is not seen, and a client that must be sure reads the topic again. Cheap enough to ask whenever the app comes to the front.",
    tags: ["sync"],
    auth: "both",
    scopes: ["read"],
    response: syncStateSchema,
  }),

  activityList: defineEndpoint({
    id: "activityList",
    method: "GET",
    path: "/api/v1/activity",
    summary: "Who added, changed or deleted what",
    description:
      "Newest first. An action that touched several records (a deleted device with its notes, an import) is listed once, by its main entry or the first that fits the filters; `related` counts the others and `?batchId=` lists them all. The log starts on the day the server was updated to the version that has it. Sign-in, passwords and API tokens are not in it, nor is what only the server keeps for itself (synced documents, readings of sensors, notifications sent). The texts of comments are not kept.",
    tags: ["activity"],
    auth: "both",
    scopes: ["read"],
    query: listActivityQuerySchema,
    response: listActivityResponseSchema,
  }),

  activityGet: defineEndpoint({
    id: "activityGet",
    method: "GET",
    path: "/api/v1/activity/{id}",
    summary: "One entry of the activity log with its texts in full",
    tags: ["activity"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: activityEntrySchema,
    errors: ["not_found"],
  }),

  householdGet: defineEndpoint({
    id: "householdGet",
    method: "GET",
    path: "/api/v1/household",
    summary: "The household's name, settings and time zone",
    tags: ["household"],
    auth: "both",
    scopes: ["read"],
    response: householdSchema,
  }),

  householdUpdate: defineEndpoint({
    id: "householdUpdate",
    method: "PATCH",
    path: "/api/v1/household",
    summary: "Change the household's name, handover date or settings",
    tags: ["household"],
    auth: "both",
    scopes: ["admin"],
    body: updateHouseholdRequestSchema,
    response: householdSchema,
  }),

  usersDirectory: defineEndpoint({
    id: "usersDirectory",
    method: "GET",
    path: "/api/v1/users/directory",
    summary: "Names of everyone in the household",
    description:
      "Id, display name and ownership share (`ownershipBps`, basis points of the shared costs the person bears; every member can read it from the frozen shares of the cost entries anyway), for assignee pickers, activity lines and split previews. Nothing else about a user. Needs the `read` scope (a token with other scopes only is refused, since the shares are money-related); a browser session has it.",
    tags: ["users"],
    auth: "both",
    scopes: ["read"],
    response: listDirectoryResponseSchema,
  }),

  usersRevokeTokens: defineEndpoint({
    id: "usersRevokeTokens",
    method: "POST",
    path: "/api/v1/users/{id}/revoke-tokens",
    summary: "Revoke all of a user's API tokens",
    description:
      "Revokes every live API token (mobile, integration, MCP) of the user, e.g. after a leaked token. Browser sessions are not affected. Returns how many tokens were revoked.",
    tags: ["users"],
    auth: "session",
    scopes: ["admin"],
    params: idParamsSchema,
    response: revokeTokensResponseSchema,
    errors: ["not_found"],
    idempotencyKey: false,
  }),

  contactsList: defineEndpoint({
    id: "contactsList",
    method: "GET",
    path: "/api/v1/contacts",
    summary: "List contacts",
    description:
      "Filter by kind, emergency flag or a search text over name, company, e-mail and phone. Sorted by sort order, then name.",
    tags: ["contacts"],
    auth: "both",
    scopes: ["read"],
    query: listContactsQuerySchema,
    response: listContactsResponseSchema,
  }),

  contactsCreate: defineEndpoint({
    id: "contactsCreate",
    method: "POST",
    path: "/api/v1/contacts",
    summary: "Create a contact",
    description:
      "externalSource and externalRef link the contact to a record in another system; the pair is unique.",
    tags: ["contacts"],
    auth: "both",
    scopes: ["write"],
    body: createContactRequestSchema,
    response: contactSchema,
    status: 201,
    errors: ["conflict"],
  }),

  contactsGet: defineEndpoint({
    id: "contactsGet",
    method: "GET",
    path: "/api/v1/contacts/{id}",
    summary: "Get a contact with the assets it is linked to",
    tags: ["contacts"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: contactDetailSchema,
    errors: ["not_found"],
  }),

  contactsUpdate: defineEndpoint({
    id: "contactsUpdate",
    method: "PATCH",
    path: "/api/v1/contacts/{id}",
    summary: "Update a contact",
    tags: ["contacts"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateContactRequestSchema,
    response: contactSchema,
    errors: ["not_found", "conflict"],
  }),

  contactsDelete: defineEndpoint({
    id: "contactsDelete",
    method: "DELETE",
    path: "/api/v1/contacts/{id}",
    summary: "Delete a contact",
    description:
      "Links to assets are removed; service log entries and defects that named the contact keep their text and lose the link.",
    tags: ["contacts"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  assetContactsList: defineEndpoint({
    id: "assetContactsList",
    method: "GET",
    path: "/api/v1/assets/{id}/contacts",
    summary: "Contacts linked to an asset",
    tags: ["contacts", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: paginationQueryOnlySchema,
    response: listAssetContactsResponseSchema,
    errors: ["not_found"],
  }),

  assetContactsLink: defineEndpoint({
    id: "assetContactsLink",
    method: "POST",
    path: "/api/v1/assets/{id}/contacts",
    summary: "Link a contact to an asset",
    description:
      "A contact can be linked to an asset once per role; repeating it is a conflict.",
    tags: ["contacts", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: linkAssetContactRequestSchema,
    response: assetContactSchema,
    status: 201,
    errors: ["not_found", "conflict"],
  }),

  assetContactsUnlink: defineEndpoint({
    id: "assetContactsUnlink",
    method: "DELETE",
    path: "/api/v1/assets/{id}/contacts/{linkId}",
    summary: "Unlink a contact from an asset",
    tags: ["contacts", "assets"],
    auth: "both",
    scopes: ["write"],
    params: assetContactParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  partsList: defineEndpoint({
    id: "partsList",
    method: "GET",
    path: "/api/v1/parts",
    summary: "List spare parts",
    description:
      "Filter by a search text, by linked asset or task, or to parts below their minimum stock. Archived parts are left out unless includeArchived=true.",
    tags: ["parts"],
    auth: "both",
    scopes: ["read"],
    query: listPartsQuerySchema,
    response: listPartsResponseSchema,
  }),

  partsCreate: defineEndpoint({
    id: "partsCreate",
    method: "POST",
    path: "/api/v1/parts",
    summary: "Create a spare part",
    description:
      "A starting stock above zero is booked as a movement. The currency defaults to the household's.",
    tags: ["parts"],
    auth: "both",
    scopes: ["write"],
    body: createPartRequestSchema,
    response: partSchema,
    status: 201,
  }),

  partsOrderNow: defineEndpoint({
    id: "partsOrderNow",
    method: "GET",
    path: "/api/v1/parts/order-now",
    summary: "Parts to order now",
    description:
      "For each task with linked parts: the parts whose stock (plus what is on order) does not cover the quantity the task needs plus the minimum stock, once today has reached the order-by date (needed-by date minus the part's lead time). Sorted by order-by date.",
    tags: ["parts"],
    auth: "both",
    scopes: ["read"],
    response: listOrderNowResponseSchema,
  }),

  partsGet: defineEndpoint({
    id: "partsGet",
    method: "GET",
    path: "/api/v1/parts/{id}",
    summary: "Get a spare part with its links and recent movements",
    tags: ["parts"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: partDetailSchema,
    errors: ["not_found"],
  }),

  partsUpdate: defineEndpoint({
    id: "partsUpdate",
    method: "PATCH",
    path: "/api/v1/parts/{id}",
    summary: "Update a spare part",
    description:
      "Stock is changed with the stock endpoint, which records a movement.",
    tags: ["parts"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updatePartRequestSchema,
    response: partSchema,
    errors: ["not_found"],
  }),

  partsDelete: defineEndpoint({
    id: "partsDelete",
    method: "DELETE",
    path: "/api/v1/parts/{id}",
    summary: "Delete a spare part",
    description:
      "Links to assets and tasks and the movement history go with it; preparations that named the part lose the link. Archive to keep the history.",
    tags: ["parts"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  partsStock: defineEndpoint({
    id: "partsStock",
    method: "POST",
    path: "/api/v1/parts/{id}/stock",
    summary: "Book a stock movement",
    description:
      "`used` takes stock out (negative delta), `bought` brings it in (positive delta) and ends a pending order, `correction` does either. Stock cannot go below zero. Completing a task that has the part linked books a `used` movement by itself.",
    tags: ["parts"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: stockMovementRequestSchema,
    response: partSchema,
    errors: ["not_found"],
  }),

  partsMovements: defineEndpoint({
    id: "partsMovements",
    method: "GET",
    path: "/api/v1/parts/{id}/movements",
    summary: "Stock movements of a part, newest first",
    tags: ["parts"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: paginationQueryOnlySchema,
    response: listMovementsResponseSchema,
    errors: ["not_found"],
  }),

  partsOrdered: defineEndpoint({
    id: "partsOrdered",
    method: "POST",
    path: "/api/v1/parts/{id}/ordered",
    summary: "Mark a part as ordered",
    description:
      "Records the order time and quantity (default: the reorder quantity); qty 0 clears the order. Booking the stock as bought clears it too.",
    tags: ["parts"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: markOrderedRequestSchema,
    response: partSchema,
    errors: ["not_found"],
  }),

  assetPartsList: defineEndpoint({
    id: "assetPartsList",
    method: "GET",
    path: "/api/v1/assets/{id}/parts",
    summary: "Spare parts of an asset",
    tags: ["parts", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: paginationQueryOnlySchema,
    response: listAssetPartsResponseSchema,
    errors: ["not_found"],
  }),

  assetPartsLink: defineEndpoint({
    id: "assetPartsLink",
    method: "POST",
    path: "/api/v1/assets/{id}/parts",
    summary: "Link a spare part to an asset",
    tags: ["parts", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: linkAssetPartRequestSchema,
    response: assetPartSchema,
    status: 201,
    errors: ["not_found", "conflict"],
  }),

  assetPartsUnlink: defineEndpoint({
    id: "assetPartsUnlink",
    method: "DELETE",
    path: "/api/v1/assets/{id}/parts/{partId}",
    summary: "Unlink a spare part from an asset",
    tags: ["parts", "assets"],
    auth: "both",
    scopes: ["write"],
    params: assetPartParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  taskPartsList: defineEndpoint({
    id: "taskPartsList",
    method: "GET",
    path: "/api/v1/tasks/{id}/parts",
    summary: "Spare parts a task uses",
    tags: ["parts", "tasks"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: paginationQueryOnlySchema,
    response: listTaskPartsResponseSchema,
    errors: ["not_found"],
  }),

  taskPartsLink: defineEndpoint({
    id: "taskPartsLink",
    method: "POST",
    path: "/api/v1/tasks/{id}/parts",
    summary: "Link a spare part to a task",
    description:
      "Completing the task takes qty of the part out of stock; undoing the completion puts it back.",
    tags: ["parts", "tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: linkTaskPartRequestSchema,
    response: taskPartSchema,
    status: 201,
    errors: ["not_found", "conflict"],
  }),

  taskPartsUpdate: defineEndpoint({
    id: "taskPartsUpdate",
    method: "PATCH",
    path: "/api/v1/tasks/{id}/parts/{partId}",
    summary: "Change the quantity a task uses",
    tags: ["parts", "tasks"],
    auth: "both",
    scopes: ["write"],
    params: assetPartParamsSchema,
    body: updateTaskPartRequestSchema,
    response: taskPartSchema,
    errors: ["not_found"],
  }),

  taskPartsUnlink: defineEndpoint({
    id: "taskPartsUnlink",
    method: "DELETE",
    path: "/api/v1/tasks/{id}/parts/{partId}",
    summary: "Unlink a spare part from a task",
    tags: ["parts", "tasks"],
    auth: "both",
    scopes: ["write"],
    params: assetPartParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  serviceLogList: defineEndpoint({
    id: "serviceLogList",
    method: "GET",
    path: "/api/v1/service-log",
    summary: "Recent service log entries across all assets",
    description: "Newest first; filter by asset, kind or a date range.",
    tags: ["service-log"],
    auth: "both",
    scopes: ["read"],
    query: listServiceLogQuerySchema,
    response: listServiceLogResponseSchema,
  }),

  assetServiceLogList: defineEndpoint({
    id: "assetServiceLogList",
    method: "GET",
    path: "/api/v1/assets/{id}/service-log",
    summary: "Service log of an asset, newest first",
    tags: ["service-log", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: listAssetServiceLogQuerySchema,
    response: listServiceLogResponseSchema,
    errors: ["not_found"],
  }),

  assetServiceLogCreate: defineEndpoint({
    id: "assetServiceLogCreate",
    method: "POST",
    path: "/api/v1/assets/{id}/service-log",
    summary: "Add a service log entry",
    description: `resolvedNoteIds: notes of this asset (see /assets/{id}/notes) the work addressed. They become resolved with this entry; another asset's note or an unknown id is a 400 and nothing is written. A vehicle's odometer value is a reading of it: ${odometerRefusal("odometer")}`,
    tags: ["service-log", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: createServiceLogRequestSchema,
    response: serviceLogEntrySchema,
    status: 201,
    errors: ["not_found"],
  }),

  assetServiceLogGet: defineEndpoint({
    id: "assetServiceLogGet",
    method: "GET",
    path: "/api/v1/assets/{id}/service-log/{entryId}",
    summary: "Get a service log entry",
    tags: ["service-log", "assets"],
    auth: "both",
    scopes: ["read"],
    params: serviceLogParamsSchema,
    response: serviceLogEntrySchema,
    errors: ["not_found"],
  }),

  assetServiceLogUpdate: defineEndpoint({
    id: "assetServiceLogUpdate",
    method: "PATCH",
    path: "/api/v1/assets/{id}/service-log/{entryId}",
    summary: "Update a service log entry",
    description: `resolvedNoteIds adds notes of this asset to those the entry resolved (open ones become resolved with it, resolved ones stay as they are); it can be the only field. Notes are reopened by changing the note, deleting the entry or undoing the completion the entry was written with; a note that has become a defect stays resolved when the entry goes. A vehicle's odometer value is a reading of it: ${odometerRefusal("odometer")}`,
    tags: ["service-log", "assets"],
    auth: "both",
    scopes: ["write"],
    params: serviceLogParamsSchema,
    body: updateServiceLogRequestSchema,
    response: serviceLogEntrySchema,
    errors: ["not_found"],
  }),

  assetServiceLogDelete: defineEndpoint({
    id: "assetServiceLogDelete",
    method: "DELETE",
    path: "/api/v1/assets/{id}/service-log/{entryId}",
    summary: "Delete a service log entry",
    description:
      "The notes the entry had resolved are open again, except a note that has become a defect meanwhile (it stays resolved); its attachments and comments go with it.",
    tags: ["service-log", "assets"],
    auth: "both",
    scopes: ["write"],
    params: serviceLogParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  vehiclesGet: defineEndpoint({
    id: "vehiclesGet",
    method: "GET",
    path: "/api/v1/assets/{id}/vehicle",
    summary: "Details of a vehicle",
    description: `Plate, VIN, registration data, tire sizes, where it is kept and the newest odometer reading. A vehicle whose details were never saved answers with empty ones (and kilometres). ${VEHICLE_ONLY_READ}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: vehicleSchema,
    errors: ["not_found"],
  }),

  vehicleStats: defineEndpoint({
    id: "vehicleStats",
    method: "GET",
    path: "/api/v1/assets/{id}/vehicle/stats",
    summary: "A vehicle in numbers",
    description: `For a year (year=) or for all time: distance driven (from the odometer readings, per month too), the cost entries of the vehicle that count as an expense in the household currency by category and per distance unit, the average and the last ten consumption values (full-to-full) per unit, the price per unit of the fuel, the mounted tire set and the next tasks of the vehicle. ${VEHICLE_ONLY_READ}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: vehicleStatsQuerySchema,
    response: vehicleStatsSchema,
    errors: ["not_found"],
  }),

  vehiclesPut: defineEndpoint({
    id: "vehiclesPut",
    method: "PUT",
    path: "/api/v1/assets/{id}/vehicle",
    summary: "Save the details of a vehicle",
    description: `Replaces the details: a field left out is cleared and the odometer unit goes back to km. Changing the unit relabels the readings, it does not convert them. \`costBookId\` is the cost book the fuel fills of the vehicle are booked into when a fill names none (an open book, else 400 on \`costBookId\`; omitted it is cleared like every other field). ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: putVehicleRequestSchema,
    response: vehicleSchema,
    errors: ["not_found"],
  }),

  vehicleModelPut: defineEndpoint({
    id: "vehicleModelPut",
    method: "PUT",
    path: "/api/v1/assets/{id}/vehicle/model",
    summary: "Store or replace the 3D model of a vehicle",
    description: `multipart/form-data with one \`file\`: a binary glTF 2 (\`.glb\`) of at most 25 MiB, which the Garage shows. The file is checked and refused with a 400 \`invalid_request\` on \`file\` whose \`details\` carry \`code\` (${VEHICLE_MODEL_REFUSAL_CODES.map((code) => `\`${code}\``).join(", ")}), \`field\` (\`file\`) and, for \`unsupported_extension\`, \`extension\` (${VEHICLE_MODEL_EXTENSIONS.map((name) => `\`${name}\``).join(", ")}) besides the English field error; \`too_large\` (more than 25 MiB) is a 413, as is a body over the request limit (that one without \`details\`). The model must be self-contained (buffers and images live in the file: no \`uri\`, \`data:\` ones included) and needs no decoder, because the app's content security policy forbids WebAssembly: Draco, Basis Universal and meshopt compression are refused. A new file keeps the part map when every node name in it is a node of the new file, else the map starts empty; the file it replaces is released. Answers the model, \`nodes\` included. ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: putVehicleModelRequestSchema,
    bodyType: "multipart",
    maxBodyBytes: MAX_MODEL_REQUEST_BYTES,
    response: vehicleModelSchema,
    errors: ["not_found"],
  }),

  vehicleModelGet: defineEndpoint({
    id: "vehicleModelGet",
    method: "GET",
    path: "/api/v1/assets/{id}/vehicle/model",
    summary: "The 3D model of a vehicle",
    description: `The file's name and size, the names of its nodes (in file order, each once, at most 5000, none longer than 200 characters) and the part map: which nodes belong to wheels, engine, energy, body and accessories (every part is there, an empty list for a part with none). \`fileUrl\` is the file itself. 404 \`not_found\` when the vehicle has no model. ${VEHICLE_ONLY_READ}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: vehicleModelSchema,
    errors: ["not_found"],
  }),

  vehicleModelFile: defineEndpoint({
    id: "vehicleModelFile",
    method: "GET",
    path: "/api/v1/assets/{id}/vehicle/model/file",
    summary: "The 3D model file of a vehicle",
    description: `The stored binary glTF as \`model/gltf-binary\`, sent with \`nosniff\`, a restrictive CSP, \`Cross-Origin-Resource-Policy: same-origin\`, \`Content-Disposition: attachment\` (a browser cannot show it, so an address opened in a tab saves it; \`fetch()\` reads it all the same) and an ETag (the sha256; \`If-None-Match\` answers 304). \`Cache-Control: private, no-cache\`: the file of a vehicle can be replaced, so it is asked about every time (a 304 costs no body). 404 \`not_found\` when the vehicle has no model. ${VEHICLE_ONLY_READ}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: [VEHICLE_MODEL_CONTENT_TYPE],
    errors: ["not_found"],
  }),

  vehicleModelPatch: defineEndpoint({
    id: "vehicleModelPatch",
    method: "PATCH",
    path: "/api/v1/assets/{id}/vehicle/model",
    summary: "Assign the nodes of the 3D model to the parts of the vehicle",
    description: `Replaces the part map: \`parts\` has the keys ${VEHICLE_MODEL_PARTS.map((part) => `\`${part}\``).join(", ")}, each a list of node names; a key left out is empty. A node belongs to one part at most (a name twice, in one part or two, is a 400 on \`parts\`) and every name must be one of \`nodes\` of the stored model (400 on \`parts\`, naming how many are not). 404 \`not_found\` when the vehicle has no model. ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: patchVehicleModelRequestSchema,
    // Up to 5000 names of up to 200 characters, each as long as UTF-8 makes a character (4 bytes at most).
    maxBodyBytes: 4 * 1024 * 1024,
    response: vehicleModelSchema,
    errors: ["not_found"],
  }),

  vehicleModelDelete: defineEndpoint({
    id: "vehicleModelDelete",
    method: "DELETE",
    path: "/api/v1/assets/{id}/vehicle/model",
    summary: "Delete the 3D model of a vehicle",
    description: `Removes the model and its part map and, when nothing else uses the stored file, the file (a file stored less than a minute ago is kept until the next cleanup). 404 \`not_found\` when the vehicle has no model. ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  fuelLogsList: defineEndpoint({
    id: "fuelLogsList",
    method: "GET",
    path: "/api/v1/assets/{id}/fuel-logs",
    summary: "Fuel log (Tankbuch) of a vehicle, newest first",
    description: `Every fill-up or charge with its price per unit and, on a full fill that closes a stretch, the distance since the previous full fill, the consumption per 100 and the cost per distance (full-to-full method: partial fills in between are added up, a fill flagged missedPrevious starts the chain again, litres and kWh are counted apart). Filter by year. ${VEHICLE_ONLY_READ}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: listFuelLogsQuerySchema,
    response: listFuelLogsResponseSchema,
    errors: ["not_found"],
  }),

  fuelLogsCreate: defineEndpoint({
    id: "fuelLogsCreate",
    method: "POST",
    path: "/api/v1/assets/{id}/fuel-logs",
    summary: "Log a fill-up or charge",
    description: `In one transaction: the odometer becomes a reading of the vehicle (source fuel_log; a value lower than the reading before is a 400 on odometer) and, unless amountMinor is 0, a cost entry of the category fuel is booked for the vehicle (title like "Tanken <station>", paid by paidByUserId, default the caller, split by splitMode, default the split of its book). The book is bookId (an open book, else 400 on bookId), else the vehicle's own book (costBookId of its details, while that book is open), else the default book. The cost entry is the fuel log entry's own: its amount, currency and date change through PATCH /fuel-logs/{id} only, and its device stays the vehicle. It needs costs:write because it books money. \`receiptTaskId\` books the fill for a task of the receipt queue: its cost entry is flagged \`reviewNeeded\` and recorded on the task (\`bookedSoFar\`), as for \`POST /costs\` (400 on the field for an unknown task or a free fill, which has no cost entry; 409 for a task that is not waiting any more). ${odometerRefusal("odometer")} ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: createFuelLogRequestSchema,
    response: fuelLogSchema,
    status: 201,
    errors: ["not_found", "conflict"],
  }),

  fuelLogsGet: defineEndpoint({
    id: "fuelLogsGet",
    method: "GET",
    path: "/api/v1/fuel-logs/{id}",
    summary: "A fuel log entry",
    tags: ["vehicles"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: fuelLogSchema,
    errors: ["not_found"],
  }),

  fuelLogsUpdate: defineEndpoint({
    id: "fuelLogsUpdate",
    method: "PATCH",
    path: "/api/v1/fuel-logs/{id}",
    summary: "Change a fuel log entry",
    description: `The reading follows the date and the odometer; the cost entry follows the amount, currency, date, station, payer, split and book (\`bookId\` moves it to another open book; a tax class is reset when the book is not tax relevant, as for any move). The fuel log entry owns the amount, currency and date of its cost entry: they change here only (\`PATCH /costs/{id}\` refuses other values, and any other device, with 409 \`conflict\`, \`details.fuelLogId\`; the cost entry's \`fuelLogId\` points back). A change of station or unit rewrites the cost entry's title and payee only while each still is what this entry wrote there last time, so a title or payee edited on the cost entry stays. An entry made free loses its cost entry, one that costs something now and has none gets one. ${odometerRefusal("odometer")}`,
    tags: ["vehicles"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: updateFuelLogRequestSchema,
    response: fuelLogSchema,
    errors: ["not_found"],
  }),

  fuelLogsDelete: defineEndpoint({
    id: "fuelLogsDelete",
    method: "DELETE",
    path: "/api/v1/fuel-logs/{id}",
    summary: "Delete a fuel log entry",
    description:
      "The odometer reading it wrote and the cost entry it booked are deleted with it (receipts attached to that cost entry too); the cost entry cannot be deleted on its own (`DELETE /costs/{id}` is a 409 `conflict`, `details.fuelLogId`).",
    tags: ["vehicles"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  tireSetsList: defineEndpoint({
    id: "tireSetsList",
    method: "GET",
    path: "/api/v1/assets/{id}/tire-sets",
    summary: "Tire sets of a vehicle",
    description: `The mounted set first, then by season; retired sets only with includeRetired=true. Each set carries the distance driven on it, a treadWarning (below 3 mm for summer, 4 mm for winter and all-season) and its age from the DOT code. ${VEHICLE_ONLY_READ}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: listTireSetsQuerySchema,
    response: listTireSetsResponseSchema,
    errors: ["not_found"],
  }),

  tireSetsCreate: defineEndpoint({
    id: "tireSetsCreate",
    method: "POST",
    path: "/api/v1/assets/{id}/tire-sets",
    summary: "Add a tire set to a vehicle",
    description: `The set is not mounted; mount it with the mount endpoint. ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: createTireSetRequestSchema,
    response: tireSetDetailSchema,
    status: 201,
    errors: ["not_found"],
  }),

  tireSetsGet: defineEndpoint({
    id: "tireSetsGet",
    method: "GET",
    path: "/api/v1/tire-sets/{id}",
    summary: "A tire set with its mount and measurement history",
    tags: ["vehicles"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: tireSetDetailSchema,
    errors: ["not_found"],
  }),

  tireSetsUpdate: defineEndpoint({
    id: "tireSetsUpdate",
    method: "PATCH",
    path: "/api/v1/tire-sets/{id}",
    summary: "Change or retire a tire set",
    description:
      "Whether the set is mounted and its tread depth change through the mount and tread endpoints only. retired: true takes a mounted set off first.",
    tags: ["vehicles"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateTireSetRequestSchema,
    response: tireSetDetailSchema,
    errors: ["not_found"],
  }),

  tireSetsDelete: defineEndpoint({
    id: "tireSetsDelete",
    method: "DELETE",
    path: "/api/v1/tire-sets/{id}",
    summary: "Delete a tire set",
    description:
      "Its events, the odometer readings they wrote and its attachments go with it. Retire the set instead to keep its history.",
    tags: ["vehicles"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  tireSetsMount: defineEndpoint({
    id: "tireSetsMount",
    method: "POST",
    path: "/api/v1/assets/{id}/tire-sets/{setId}/mount",
    summary: "Mount a tire set",
    description: `Takes the mounted set off (an unmounted event of the same day) and mounts this one. With an odometer value the vehicle gets that reading (source tire_change). ${odometerRefusal("odometer")} Nothing is changed when the odometer value is refused or when the date is before the day the set that would be taken off was mounted (400 on \`date\`; the same day is fine). 409 for a retired set and for one that is already mounted. ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["write"],
    params: tireSetMountParamsSchema,
    body: mountTireSetRequestSchema,
    response: tireSetDetailSchema,
    errors: ["not_found", "conflict"],
  }),

  tireSetsTread: defineEndpoint({
    id: "tireSetsTread",
    method: "POST",
    path: "/api/v1/tire-sets/{id}/tread",
    summary: "Record a tread depth measurement",
    description: `Adds a measurement event; the newest measurement is the set's current depth. With an odometer value the vehicle gets that reading as well. ${odometerRefusal("odometer")}`,
    tags: ["vehicles"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: measureTreadRequestSchema,
    response: tireSetDetailSchema,
    status: 201,
    errors: ["not_found"],
  }),

  odometerList: defineEndpoint({
    id: "odometerList",
    method: "GET",
    path: "/api/v1/assets/{id}/odometer",
    summary: "Odometer readings of a vehicle, newest first",
    description: `Every reading ever recorded, by date and then by when it was entered. Readings are never pruned. ${VEHICLE_ONLY_READ}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: listOdometerQuerySchema,
    response: listOdometerResponseSchema,
    errors: ["not_found"],
  }),

  odometerCreate: defineEndpoint({
    id: "odometerCreate",
    method: "POST",
    path: "/api/v1/assets/{id}/odometer",
    summary: "Record an odometer reading",
    description: `The date defaults to today and must not be in the future. A value lower than the reading before it or higher than the reading after it (by date) is a 400 on \`value\` with \`details.code\` \`lower_than_previous\` or \`higher_than_next\`, \`details.field\` and \`details.reading\` (\`{value, date}\` of the reading in the way), unless \`force\` is true (a replaced instrument cluster). The newest reading becomes the signal \`odometer:<asset id>\` that tasks with a counter trigger read, so due dates, estimates and notifications follow at once. ${VEHICLE_ONLY_WRITE}`,
    tags: ["vehicles", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: recordOdometerRequestSchema,
    response: odometerReadingSchema,
    status: 201,
    errors: ["not_found"],
  }),

  odometerDelete: defineEndpoint({
    id: "odometerDelete",
    method: "DELETE",
    path: "/api/v1/odometer-readings/{id}",
    summary: "Delete an odometer reading",
    description:
      "Deletes a reading a person typed in; the vehicle's newest remaining reading becomes its current one. A reading written for a completion, a service log entry, a fuel log entry or a tire change belongs to that record and goes when the record is changed or deleted: deleting it here is a 409 `conflict` that names the owner (`details.source`, `details.sourceId`). A reading whose record no longer exists is free and can be deleted.",
    tags: ["vehicles"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found", "conflict"],
  }),

  costsList: defineEndpoint({
    id: "costsList",
    method: "GET",
    path: "/api/v1/costs",
    summary: "List cost entries",
    description:
      "Newest first by date. Filter by book (`bookId`; an unknown book is a 404, not an empty list), year or a date range (`from`/`to`), category, asset, room, defect, who paid (`paidBy`, a user id or `me`), whether a person still has to review the entry (`reviewNeeded=true|false`), the tag it carries (`tagId`; an unknown tag is a 404) and a search text over title, payee and notes. Amounts are minor units of the entry's currency: positive = expense, negative = refund. Every entry carries its book and whether that book is tax relevant (`bookTaxRelevant`) and its tags. `paidBy` also finds an entry several people paid (any of its payers). `payers` (who paid what, signed like the entry) and `bearers` (everybody who bears a part, people outside the household of a group book included) are always present; `shares` lists household members only, for clients from before group books. An entry in another currency with a frozen conversion carries `exchangeRate`, `convertedAmountMinor` and `convertedCurrency`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: listCostsQuerySchema,
    response: listCostsResponseSchema,
    errors: ["not_found"],
  }),

  costsCreate: defineEndpoint({
    id: "costsCreate",
    method: "POST",
    path: "/api/v1/costs",
    summary: "Book a cost",
    description:
      "`bookId` defaults to the default book (`isDefault` in `GET /cost-books`; an archived book is a 400 on `bookId`), `currency` to the household's, `date` to today. `splitMode` defaults to the book's default split: `ownership` divides by the people's current ownership shares, `equal` equally among everybody or, with `participantIds`, among those household members only (each listed once), `custom` by exactly one of `shares` (percent as basis points, sum 10000) or `shareAmounts` (each person's exact part: household members, each once, positive minor units adding up to the absolute amount, also for a refund; a person who bears nothing is left out), `none` does not split; `participantIds` with any other split, and `shares` or `shareAmounts` with any other than `custom`, are a 400 on the field, both together a 400 on `shareAmounts`, `custom` with neither a 400 on `shares`. The shares are frozen with the entry; the parts (`shares[].amountMinor`) add up to the amount exactly (the amounts entered, else largest remainder, ties to the earlier user id), and `customSplitBy` says how a custom split was entered (`percent` or `amount`). `countsAsExpense` defaults to false for a mortgage repayment (equity), else true. `deductible` other than `unknown` needs a tax relevant book (400 on `deductible` otherwise). `tagIds` label the entry with tags (`/cost-tags`; 400 on `tagIds` for one that does not exist). A finance provider's transaction is booked by accepting its suggestion; `financeSuggestionId` instead ties an entry you book by hand to one of your own pending cost suggestions from the finance app (`GET /finance/matches` finds them): in the same transaction the suggestion is accepted and the entry remembers the transaction, so it is never booked twice and its back-link is written (404 for a suggestion that is not yours, 400 on the field when it is not a cost or its amount or currency differs from the entry's, 409 when it is decided already). Without `financeSuggestionId`, when exactly one of the payer's pending cost suggestions looks like the new entry (same amount and currency, at most 3 days apart, similar text) it becomes a `link` suggestion to this entry in the same transaction (a recurring booking does the same); nothing is accepted by itself, and several fitting suggestions change nothing. `receiptTaskId` books the entry for a task of the receipt queue (`/ai-tasks`): in the same transaction the entry is flagged `reviewNeeded` and recorded on the task (`bookedSoFar` of `GET /ai-tasks/{id}`, `receiptTaskId` on the entry), so an interrupted client or another one sees what is booked already; an unknown task is a 400 on the field, a task that is done or dismissed a 409 `conflict` (`details.status`). A repeated `idempotencyKey` (8 to 128 characters; unique per person who books, whatever credential they use) returns the first entry with status 200 and books nothing; the same key for a different entry (amount, currency, category, title or receipt task; book, date or payer when the retry names them; the split as far as the retry names it: the mode, the same basis points per person for `shares` on an entry split in percent, the same amounts per person for `shareAmounts` on one split as amounts, the same people for `participantIds`) is a 409 `conflict`; once the entry is deleted its key is free again. Send one per attempt to save, and keep it for a retry that got no answer. A 409 `conflict` carries `details.code` so a client does not have to guess: `idempotency_key_reused` (the key stands for another entry), `suggestion_decided` (the suggestion named by `financeSuggestionId` was accepted or dismissed already, or its transaction is booked) or `receipt_task_closed` (the receipt task is not waiting any more; `details.status`). A refused request books nothing and spends no key. **Several payers**: `payers: [{userId | participantId, amountMinor}]` (positive minor units of the entry's currency, adding up to the absolute amount, each person once; 400 on `payers`) says who paid what, also for a refund; never together with `paidByUserId` or `paidByParticipantId` (400 on `payers`), which name one person who paid all of it (`paidByUserId: null`: nobody). An entry with several payers names in `paidByUserId` the member who paid most (the earlier user id on a tie). **Other currency**: `exchangeRate` (household units per 1 unit of `currency`, a plain decimal with a point, at most 6 digits before it and 12 after, more than zero: `0.9432`) or `convertedAmountMinor` (what the entry came to in the household currency, positive; the rate it implies is stored) freezes a conversion with the entry. At most one of them (400 on `convertedAmountMinor`), only for a currency other than the household's (400 on the field), and a converted amount of zero or beyond the largest entry is a 400 on `exchangeRate`. Balances, totals, budgets and statistics then count the entry by the converted amount (`convertedAmountMinor` and `convertedCurrency` in the answer, signed like the amount; each person's part by `bearers[].convertedAmountMinor`); an entry in another currency without one stays out of them and is counted in `otherCurrencyCount`. `GET /costs/exchange-rates` offers the rates the household used last. **People outside the household**: in a group book (`group` in `GET /cost-books/{id}`) an entry names people by `userId` (a member of the book) or `participantId` (a person outside the household in that book): `paidByParticipantId` names who paid, `shares` and `shareAmounts` take `participantId` instead of `userId`, `outsideParticipantIds` narrow an `equal` split together with `participantIds` (an `equal` split without either is everybody of the book who is not archived). Only people of the book may be named (400 on the field that names them), an archived person takes no new entry, and a group book has no `ownership` split (400 on `splitMode`). The answer lists everybody who bears a part in `bearers` and every payer in `payers` (`shares` stays the members only, as before).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: createCostRequestSchema,
    response: costEntrySchema,
    status: 201,
    errors: ["conflict"],
  }),

  costsSummary: defineEndpoint({
    id: "costsSummary",
    method: "GET",
    path: "/api/v1/costs/summary",
    summary: "Costs of a year: totals and settlement",
    description:
      "Totals per category, month and asset (top ten) and per tax class count entries in the household currency that count as an expense; mortgage repayments are reported as `equityTotalMinor`; the tax classes count the entries of tax relevant books only. `people` and `settlement` cover every split entry with a payer of the year: `balanceMinor` = paid - share, and `settlement` lists who pays whom to square the balances. Recorded payments (`/settlements`) are not part of a year: the running balance with them is `GET /costs/balances`. With `assetId`, `bookId` or `tagId` only the entries of that asset, book or tag are counted; a `bookId` or `tagId` that names nothing is a 404. An entry in another currency counts by the conversion frozen with it, `otherCurrencyCount` counts those that have none. In a group book (people outside the household) `expenseTotalMinor` and the breakdowns count what the household's members bear of an entry; with that book's `bookId` `parties` lists everybody (`{userId | participantId, name, outside, paidMinor, shareMinor, sentMinor, receivedMinor, balanceMinor}`) and `suggestedTransfers` the payments between any two people that would square them, while `people` stays the members only and `settlement` is empty; the year of all books leaves the balances of group books out of `people`, `settlement` and `parties`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: costsSummaryQuerySchema,
    response: costsSummarySchema,
    errors: ["not_found"],
  }),

  costsExchangeRates: defineEndpoint({
    id: "costsExchangeRates",
    method: "GET",
    path: "/api/v1/costs/exchange-rates",
    summary: "The exchange rates the household used last",
    description:
      'To prefill the rate of a foreign-currency entry or payment: for every currency other than the household\'s that an entry or a payment was converted from into the household currency (`exchangeRate` on `POST /costs` and `POST /settlements`), the rate used most recently, by the date of the entry or payment, then by when it was entered: `{currency, rate, date}` sorted by currency, with the household currency as `baseCurrency`. A rate is household units per one unit of the foreign currency ("0.9432": 1 EUR is 0.9432 CHF). Only what the household entered itself is offered, there is no external source of rates; empty while nothing was converted. Read scope.',
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    response: exchangeRatesSchema,
  }),

  costsRecentCategories: defineEndpoint({
    id: "costsRecentCategories",
    method: "GET",
    path: "/api/v1/costs/recent-categories",
    summary: "The categories the newest entries used",
    description:
      "How often each category was used by the newest 100 entries of each book (`entriesPerBook`), as rows `{bookId, category, count}` per book in the order of the books, most used first: what a form needs to offer the likely categories first without reading whole entries. Every entry counts, refunds and other currencies too; archived books are included. With `bookId` only that book is answered (a book that does not exist is a 404). Read scope.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: recentCategoriesQuerySchema,
    response: recentCategoriesSchema,
    errors: ["not_found"],
  }),

  costsMoveToBook: defineEndpoint({
    id: "costsMoveToBook",
    method: "POST",
    path: "/api/v1/costs/move-to-book",
    summary: "Move cost entries to another book",
    description:
      'Moves the entries in `ids` (1 to 500) or every entry of the device `assetId` into the book `bookId`, all or nothing in one transaction; give exactly one of `ids` and `assetId` (400 on `ids` otherwise). The book must be open (400 on `bookId` for an unknown or archived one), an unknown id is a 400 on `ids` and nothing moves, an unknown device a 400 on `assetId`. Entries already in the book are counted as `unchanged`. An entry keeps its split, payer and frozen shares: moving changes which ledger it counts in (summaries, balances, the book\'s CSV), not who bears it. Entries booked by a fuel log entry move too (the fill owns their amount, currency, date and device only). Moving into a book that is not tax relevant resets a tax class other than `unknown` to `unknown` (`deductibleReset` counts them). With `dryRun: true` nothing is written: the same checks and the same numbers come back with `dryRun: true`, `moved` and `deductibleReset` saying what a move would do and `years` the first and last year of the dates of the entries that would move (null when none would), so a client can show "23 entries from 2024-2026, 5 lose their tax class" before the person confirms. A real move answers `dryRun: false` and the same `years` of what it moved. Entries that name somebody the target book does not have (a member a group book lacks, a person outside the household of another book) cannot move there: a 400 on `bookId` with `details.code` `book_people` and the number of such entries in `details.entryCount`, and nothing moves (a dry run says the same). So can an entry split by ownership shares not move into a group book, which has no ownership split: the same 400 with `details.code` `book_split` (checked after the people; give those entries another split first).',
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: moveCostsToBookRequestSchema,
    response: moveCostsToBookResultSchema,
  }),

  costsImport: defineEndpoint({
    id: "costsImport",
    method: "POST",
    path: "/api/v1/costs/import",
    summary: "Import cost entries from a spreadsheet",
    description:
      "multipart/form-data with `file` (an Excel workbook, .xlsx or legacy .xls, or a CSV file; at most 5 MiB; judged by its bytes, never its name) and optionally `options`, JSON text (`CostImportOptions`). Stateless: nothing is stored, the client sends the same file again to book. With `dryRun` (the default) nothing is written and the answer is a preview: the workbook's `sheets` and the one read (`sheet`, by name; else the first visible one with values), the recognised `layout` (`hauswart_csv` = the CSV export of `GET /costs/export.csv`, `splid`, `splitwise`, `tricount`, `generic`), the `headerRow` (found in the first 20 rows, or `options.headerRow`, the row number as the spreadsheet shows it; 0 = none), the `columns` (index, letter, header, three sample values, kind), the `mapping` used (the proposal, with every part the request gives taking its place: send it back changed to remap), the `defaults` applied, the data rows of `options.preview` (`offset`, `limit` up to 500, 100 by default) and every row with an error, a warning or the duplicate flag in `issues` (at most 500), each with what it would book (`entries` as `POST /costs` would get them, one per payer when several paid; or a `payment` between two people as `POST /settlements` would get it) and `errors`/`warnings` (`field`, `code`, an English `message`, the cell text in `value`), plus `counts` (data rows: `rows = entryRows + payments + skipped = valid + invalid`; empty rows and total lines apart) and `totals` per currency over the whole sheet, how text dates and amounts were read (`dates`, `amounts`: whether `mapping.dateOrder` or `mapping.decimalSeparator` is needed), the texts that matched nothing (`unmatched`: categories, books, people; `categoryMap`, `bookMap`, `personMap` map them), the map entries that resolved texts of the sheet (`mapped`, with their row counts and what they stand for) and the tags booking would create (`newTags`). Per-person columns (`mapping.persons`): `share` (one column per person: amount, percent or weight), `paid_and_share` (what each paid and their share), `net` (each person's balance change); a column of somebody who is not a member must be empty or zero. Parts that add up to the amount to the minor unit are booked as they are, parts off by at most one minor unit per person or with more decimals than the currency are divided by largest remainder (`shares_as_weights`); parts equal to the equal split are booked as `equal` (with `participantIds` when not everybody shares), others as `custom` with `shareAmounts`. Several payers book one entry per payer (`several_payers`). Payments between two people (a type column saying so, the category `Payment`/`Zahlung`, or a payment word as the title of a row where one person paid what one other bears) are recorded as payments, or left out with `payments: skip`; as for `POST /settlements` only the person who receives a payment (or an administrator) records it, so a payment row the caller may not record is left out too, as `payments_skipped`, in the preview as well; a row that only looks like one is booked as an entry with the warning `looks_like_payment` (`rowOverrides` decides single rows). With `dryRun: false` the rows to book are booked in one transaction, all or nothing; while rows have errors that is refused with 400 `invalid_request` `details.code` `invalid_rows` unless `skipInvalid`. Rows that look like an entry that exists (same book, date, amount, currency and title; for a payment the same people too) are `duplicate` and left out unless `includeDuplicates`. Every entry and payment gets an idempotency key made of the file's SHA-256, the sheet and the row: a row of the same file booked before by the same person under any of its keys (as entries or as a payment, with whatever mapping) is `alreadyImported` and books nothing again, with the warning `imported_differently` when this run would book it otherwise; only a row of several payers some of whose entries were deleted since books the missing ones, while the rest is as this run books it (else the row error `imported_partially`). Entries are booked with `source` `manual`. Refusals are 400 `invalid_request` with `details.code` (`COST_IMPORT_ERROR_CODES`): `empty`, `too_large` (413; `details.limit` (`COST_IMPORT_TOO_LARGE_LIMITS`) `request` (the request body is over its limit), `file`, `entries` (zip entries), `unzipped`, `sheets`, `cells`, `strings`, `styles`, `memory` (the parser process went past its memory budget) or `costs` (more entries to book than the household's cap, 15000 up to six members and 100000 / members beyond; `details.max`, `details.entries`)), `unsupported_type` (415: HTML, XML, PDF, xlsb, ods, ... are not read), `encrypted`, `unreadable`, `timeout` (reading took more than 5 s), `too_many_rows` (more than 5000 data rows; never cut), `too_many_columns` (a value beyond column 64), `no_header_row` (`details.rows`: the first 20 rows as text, to pick one); these three carry `details.sheets` and `details.sheet` as in the answer, to pick another sheet; `unknown_sheet` (`details.sheets`), `mapping_invalid` (`details.field`), `invalid_rows`; `busy` is a 503 `internal` (also for a second import of the same person while the first is read). Each file is read in a parser process of its own under the kernel's limits, killed after 5 s or at its memory budget. At most 20 imports per person and minute (429). When booked, `booked` names the entries, payments and tags written and the `years` they fall in; `counts.skippedBy` counts the skipped data rows by reason; total lines left out are listed in `issues` too. Rows hidden in the workbook and dated rows titled with a total word are read, with the warnings `hidden_row` and `looks_like_total`. A cost book with people outside the household takes no import: named in a sheet it is `unknown_book`, as `defaults.bookId` it is a `mapping_invalid`; entries and payments are booked without a conversion, as before. Takes no `Idempotency-Key` header: the preview is stateless and can be large, and the rows' own keys make booking the same file again safe.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: costImportRequestSchema,
    bodyType: "multipart",
    maxBodyBytes: COST_IMPORT_MAX_REQUEST_BYTES,
    tooLargeDetails: {
      code: "too_large",
      limit: "request",
    } satisfies {
      code: CostImportErrorCode;
      limit: CostImportTooLargeLimit;
    },
    response: costImportResultSchema,
    errors: ["rate_limited"],
    idempotencyKey: false,
  }),

  costsExport: defineEndpoint({
    id: "costsExport",
    method: "GET",
    path: "/api/v1/costs/export.csv",
    summary: "Cost entries of a year as CSV",
    description:
      "UTF-8 with a byte order mark, semicolon separated and CRLF line ends (opens in Swiss Excel). Amounts are plain decimals with a point and no thousands separator (`-12.50`), so they parse the same everywhere. Text that would be read as a formula is prefixed with an apostrophe. Columns are only ever added at the end (`tags` is the last one: the tag names of the entry, by name, separated by a comma and a space). With `bookId` or `tagId` only that book's or tag's entries are exported (404 for one that does not exist). Since conversions and several payers the columns `exchange_rate` (the frozen rate), `amount_household` (what the entry comes to in the household currency: its amount in that currency, the converted amount with a conversion, empty for another currency without one) and `payers` (only for an entry that several people or a person outside the household paid: `Name 60.00, Name 40.00`, in the entry's currency, ordered by id) follow `tags`, so `tags` is no longer the last column.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: exportCostsQuerySchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: ["text/csv"],
    errors: ["not_found"],
  }),

  costsGet: defineEndpoint({
    id: "costsGet",
    method: "GET",
    path: "/api/v1/costs/{id}",
    summary: "Get a cost entry",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: costEntrySchema,
    errors: ["not_found"],
  }),

  costsUpdate: defineEndpoint({
    id: "costsUpdate",
    method: "PATCH",
    path: "/api/v1/costs/{id}",
    summary: "Change a cost entry",
    description:
      "Setting `splitMode` to `ownership` or `equal` splits again by the people's current shares (`equal` among everybody); `shares` (basis points) and `shareAmounts` (each person's exact part, positive minor units adding up to the absolute amount the entry has after the change, also for a refund) need `custom` (the entry's, or the one set in the same request), never both (400 on `shareAmounts`), and `custom` set on an entry with another split needs one of them (400 on `shares`); `participantIds` need an `equal` split (the entry's, or the one set in the same request) and split again among those members. `shareAmounts` replace the split; `shares`, `participantIds` or another mode replace it and leave no exact amounts (`customSplitBy` reads `percent` then), even `shares` that repeat the `shareBps` the entry answers with. Changing only the amount keeps the frozen shares: an entry split as amounts whose amount changes in size without new `shareAmounts` drops its exact amounts and keeps the proportions (its basis points), so it stays `custom` and reads `customSplitBy: percent`; the same amount again, or with the other sign, keeps them, and so does a change of `currency` alone (the amounts are minor units like `amountMinor`; a currency change with another `amountMinor` drops them). `tagIds` replaces the entry's tags (an empty list removes them all). `financeSuggestionId` ties the entry to one of your own pending cost suggestions from the finance app as when booking (checked against the amount and currency the entry has after the change; 409 for an entry that is tied to a finance item already, unless it is that very suggestion, which changes nothing). `bookId` moves the entry to another book that is not archived (an entry may stay in an archived book); moving it to a book that is not tax relevant resets its `deductible` to `unknown` unless the request sets it, and `deductible` other than `unknown` (and other than the entry's own) is a 400 there. An entry booked from a finance provider keeps its source; its back-link in the provider is refreshed. An entry a fuel log entry booked (`fuelLogId` is set) keeps its amount, currency, date and device as that entry has them: asking for other values is a 409 `conflict` with `details.fuelLogId` (the first three change with `PATCH /fuel-logs/{id}`, the device is the vehicle and stays); sending the current values is fine, and category, title, notes, payee, payer, split, deductibility, room, defect and service log entry stay editable here. A 409 about the finance link carries `details.code`: `entry_tied` (the entry is tied to a finance item already) or `suggestion_decided` (the suggestion named by `financeSuggestionId` is decided already); the fuel log lock has `details.fuelLogId` instead. `payers`, `paidByParticipantId`, `exchangeRate`, `convertedAmountMinor`, `outsideParticipantIds` and the `participantId` forms of `shares` and `shareAmounts` work as on create. **Payers**: `payers` replaces who paid (one row makes that person the only payer); `paidByUserId` or `paidByParticipantId` makes that one person the only payer, `paidByUserId: null` nobody; a `paidByUserId` equal to the one the entry shows while it has several payers is no change (a client that sends back what it read keeps them); a change of the amount scales the payers in proportion (largest remainder, they keep adding up to the amount) and a change of its sign flips them. **Conversion**: `exchangeRate` or `convertedAmountMinor` sets it, `null` for either clears it (at most one of the two); a change of the amount or its sign converts again at the stored rate (400 on `amountMinor` when that gives zero or too much: name a new conversion), a change of currency drops the conversion unless the request names a new one, and while neither changes it stays. Moving an entry with `bookId` into or out of a group book is a 400 on `bookId` while the entry names somebody the target book does not have (`details.code` `book_people`, `details.entryCount` 1) or, into a group book, while it is split by ownership shares, which a group book has none of (`details.code` `book_split`; send another `splitMode` in the same request to move it).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: updateCostRequestSchema,
    response: costEntrySchema,
    errors: ["not_found", "conflict"],
  }),

  costsDelete: defineEndpoint({
    id: "costsDelete",
    method: "DELETE",
    path: "/api/v1/costs/{id}",
    summary: "Delete a cost entry",
    description:
      "Removes the entry with its comments and attachments, and its back-link in the finance provider. A transaction booked from a provider is not offered again. An entry a fuel log entry booked (`fuelLogId` is set) goes with that entry: 409 `conflict` with `details.fuelLogId`, delete it with `DELETE /fuel-logs/{id}`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found", "conflict"],
  }),

  costsReview: defineEndpoint({
    id: "costsReview",
    method: "POST",
    path: "/api/v1/costs/{id}/review",
    summary: "Mark a cost entry as reviewed",
    description:
      "Clears `reviewNeeded` and records who looked at the entry and when (`reviewedByUserId`, `reviewedAt`). Entries booked from a receipt in the receipt queue (`/ai-tasks`) are flagged until somebody does this. Reviewing an entry nobody has to review changes nothing and answers 200 with the entry as it is (the first reviewer stays), so a retry is harmless. No request body.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: costEntrySchema,
    errors: ["not_found"],
  }),

  costsBalances: defineEndpoint({
    id: "costsBalances",
    method: "GET",
    path: "/api/v1/costs/balances",
    summary: "Where everybody stands: running balances and suggested payments",
    description:
      "All-time balance per household member: paid - share over the split entries with a payer, plus the payments they made (settlements) minus those they received; positive means the others owe this person. Pass `bookId` for one book (its settlements only; payments across all books cannot be attributed and stay out) or `all=true` for every book together, archived ones and payments across all books included; without parameters all books are used. A book together with `all=true`, or `all=false` without a book, is a 400; an unknown `bookId` is a 404. In the view of one book `crossBookSettlements` says how many recorded payments across all books (and for how much, household currency) the view leaves out; in the view of all books it is null. Only the household currency is counted (`otherCurrencyCount` says how many entries and payments were left out). `suggestedPayments` are the fewest payments that square the balances; each says in `canRecord` whether the caller may record it as paid (its receiver is the caller, or an administrator asks; for a person outside the household in `suggestedTransfers` any member), so a client shows the button or says who confirms the receipt without trying. A server from before the rule leaves it out; read that as allowed. The per-year settlement in `GET /costs/summary` is separate and does not include recorded payments. **Other currencies**: an entry or a payment in another currency with a frozen conversion counts by the converted amount; `otherCurrencyCount` counts only those without one. **Group books**: a book with people outside the household (see `PUT /cost-books/{id}/participants`) has balances of its own: its entries and payments are not part of the household-wide view (no `bookId`, `all=true`, the dashboard), and with its `bookId` the answer has `group: true`, `parties` (every person of the book who is not archived or still has something in it, `{userId | participantId, name, outside, paidMinor, shareMinor, sentMinor, receivedMinor, balanceMinor}`) and `suggestedTransfers` (the fewest payments between any two people that square them, each with `fromUserId | fromParticipantId`, `toUserId | toParticipantId`, the names and `outside` flags). `people` then lists the household members of the book only and `suggestedPayments` is empty, so a client from before group books reads what it always read. Every view carries `group` and `parties`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: costBalancesQuerySchema,
    response: costBalancesSchema,
    errors: ["not_found"],
  }),

  costBooksList: defineEndpoint({
    id: "costBooksList",
    method: "GET",
    path: "/api/v1/cost-books",
    summary: "List cost books",
    description:
      "The ledgers entries are booked into (by default `Wohnung`, `Haushalt` and `Auto`). Active books by sort order; archived ones only with `includeArchived=true`, after the active ones. `isDefault` marks the book an entry without `bookId` goes to: exactly one book has it, never an archived one and never a group book (a book with people outside the household), and reordering the books does not move it.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: listCostBooksQuerySchema,
    response: listCostBooksResponseSchema,
  }),

  costBooksCreate: defineEndpoint({
    id: "costBooksCreate",
    method: "POST",
    path: "/api/v1/cost-books",
    summary: "Create a cost book",
    description:
      "`slug` is derived from the name, `defaultSplitMode` is `ownership` (or `equal`, `none`), `taxRelevant` false (only a tax relevant book takes a `deductible` class on its entries) and the book goes to the end of the list. `isDefault: true` makes it the default book (the previous one stops being it; a group book cannot be the default: 400 on `isDefault` together with `participants`). Names are unique without regard to case, umlauts included (409 `conflict`). `participants` (see `PUT /cost-books/{id}/participants`; a member by `userId`, a person outside the household by `name`) makes it a group book from the start: at least two people (400 on `participants`), the default split is `equal` and `ownership` is a 400 on `defaultSplitMode`. The answer carries `group` and `participants` (an ordinary book lists every household member).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: createCostBookRequestSchema,
    response: costBookSchema,
    status: 201,
    errors: ["conflict"],
  }),

  costBooksGet: defineEndpoint({
    id: "costBooksGet",
    method: "GET",
    path: "/api/v1/cost-books/{id}",
    summary: "Get a cost book",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: costBookSchema,
    errors: ["not_found"],
  }),

  costBooksUpdate: defineEndpoint({
    id: "costBooksUpdate",
    method: "PATCH",
    path: "/api/v1/cost-books/{id}",
    summary: "Change, archive or restore a cost book",
    description:
      "`archived` archives (closed to new entries; its entries and payments stay and still count in the balances) or restores. The last book that is not archived cannot be archived (409 `conflict`), nor the last open book without people outside the household while group books are open (409 `conflict`, `details.lastOrdinaryBook`: the default has to be one of them). `isDefault: true` makes the book the default in the same step the previous default loses it (400 on `isDefault` for an archived book that stays archived, and for a group book: the default is never one; restore and default may be sent together); `isDefault: false` on the default book is a 409, name another default instead. Archiving the default book hands the default to the first book that is still open and has no people outside the household (by sort order); restoring a book never makes it the default. Switching `taxRelevant` off keeps what its entries say about their tax class; it stays out of the tax breakdown. A group book cannot take `ownership` as its default split (400 on `defaultSplitMode`); its people are changed with `PUT /cost-books/{id}/participants`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: updateCostBookRequestSchema,
    response: costBookSchema,
    errors: ["not_found", "conflict"],
  }),

  costBooksParticipantsPut: defineEndpoint({
    id: "costBooksParticipantsPut",
    method: "PUT",
    path: "/api/v1/cost-books/{id}/participants",
    summary: "Set the people of a cost book (a group book)",
    description:
      "Replaces the people of the book with the list in `participants`, in that order: a household member by `userId`, a person outside the household that is in the book already by `participantId` (their id and entries stay; `name` renames them), a new one outside the household by `name` (1 to 60 characters, unique in the book without regard to case); `archived: true` closes a person to new entries while they stay in the entries and balances they are part of. A list of at least two people makes it a **group book**: the balances of its entries and payments are the group's own and no longer part of the household's (`GET /costs/balances` without a book, the dashboard), entries name people by `userId` or `participantId` and only people of the book may be named (400 on the field), the default split is never `ownership` (it becomes `equal`), and what the household's members bear of an entry is what counts as the household's expense. One person (400 on `participants`), a member or a name twice, an unknown member or a `participantId` that is not in this book are a 400 on `participants`. A person who is part of entries or payments cannot be left out (409 `conflict`, `details.people[]` = `{userId, participantId, name, entryCount, settlementCount}`): list them, archived if they take no new entries; everybody else left out is removed. An empty list makes the book an ordinary one again (every household member, nobody outside), a 409 with the same details while a person outside the household is part of entries or payments. The default book cannot be given people of its own: a list of people on it is a 409 `conflict` with `details.isDefault` true, make another book the default first. The answer is the book with `group` and `participants`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: setCostBookParticipantsRequestSchema,
    response: costBookSchema,
    errors: ["not_found", "conflict"],
  }),

  costBooksDelete: defineEndpoint({
    id: "costBooksDelete",
    method: "DELETE",
    path: "/api/v1/cost-books/{id}",
    summary: "Delete an empty cost book",
    description:
      "Only a book without entries, payments and recurring costs can be deleted; otherwise 409 `conflict` with `details.entryCount` and `details.settlementCount` (or `details.recurrenceCount`): archive it instead. The last book that is not archived cannot be deleted either, nor the last open book without people outside the household while group books are open (409 `conflict`, `details.lastOrdinaryBook`). Deleting the default book hands the default to the first book that is still open and has no people outside the household. The book's budgets go with it.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found", "conflict"],
  }),

  costTagsList: defineEndpoint({
    id: "costTagsList",
    method: "GET",
    path: "/api/v1/cost-tags",
    summary: "List cost tags",
    description:
      "The labels cost entries carry, by name without regard to case, with the number of entries that carry each. Not paged: there are at most 200.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    response: listCostTagsResponseSchema,
  }),

  costTagsCreate: defineEndpoint({
    id: "costTagsCreate",
    method: "POST",
    path: "/api/v1/cost-tags",
    summary: "Create a cost tag",
    description:
      "`color` is a key the client maps to a colour and defaults to `gray`. Names are unique without regard to case, umlauts included (409 `conflict`), and there are at most 200 tags (409).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: createCostTagRequestSchema,
    response: costTagSchema,
    status: 201,
    errors: ["conflict"],
  }),

  costTagsGet: defineEndpoint({
    id: "costTagsGet",
    method: "GET",
    path: "/api/v1/cost-tags/{id}",
    summary: "Get a cost tag",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: costTagSchema,
    errors: ["not_found"],
  }),

  costTagsUpdate: defineEndpoint({
    id: "costTagsUpdate",
    method: "PATCH",
    path: "/api/v1/cost-tags/{id}",
    summary: "Rename or recolour a cost tag",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: updateCostTagRequestSchema,
    response: costTagSchema,
    errors: ["not_found", "conflict"],
  }),

  costTagsDelete: defineEndpoint({
    id: "costTagsDelete",
    method: "DELETE",
    path: "/api/v1/cost-tags/{id}",
    summary: "Delete a cost tag",
    description:
      "The entries (and recurring costs) that carried the tag stay, without it.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  costBudgetsList: defineEndpoint({
    id: "costBudgetsList",
    method: "GET",
    path: "/api/v1/cost-budgets",
    summary: "List cost budgets",
    description:
      "What the household wants to spend in a book, a category or both, per calendar month or year, in the order the budgets were made; inactive ones included. Where they stand is `GET /costs/budgets/status`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    response: listCostBudgetsResponseSchema,
  }),

  costBudgetsCreate: defineEndpoint({
    id: "costBudgetsCreate",
    method: "POST",
    path: "/api/v1/cost-budgets",
    summary: "Set a cost budget",
    description:
      "For a book (`bookId`), a category (`category`) or both (400 on `bookId` when it names neither), per `month` or `year`, in the household currency of the day. One budget per book, category and period (409 `conflict`). Deleting a book deletes its budgets.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: createCostBudgetRequestSchema,
    response: costBudgetSchema,
    status: 201,
    errors: ["conflict"],
  }),

  costBudgetsStatus: defineEndpoint({
    id: "costBudgetsStatus",
    method: "GET",
    path: "/api/v1/costs/budgets/status",
    summary: "Where the active budgets stand",
    description:
      "For every active budget: what the entries in its scope add up to (entries that count as an expense, refunds netted off, in the budget's currency) in the month `year`/`month` for a monthly budget or in the whole `year` for a yearly one, what is left, the whole percent used and a `state`: `ok`, `warning` from 80 % (`warningPercent`) or `exceeded` from 100 %. `year` and `month` default to today in the household zone, each on its own. Nothing is announced by a notification; a client shows the state.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: costBudgetStatusQuerySchema,
    response: costBudgetStatusSchema,
  }),

  costForecastGet: defineEndpoint({
    id: "costForecastGet",
    method: "GET",
    path: "/api/v1/costs/forecast",
    summary: "What the next 12 months will cost",
    description:
      "Worked out from what the household already has: recurring costs, insurance premiums, open bills of the finance app, payments that repeat in the booked entries, tasks that cost something (`expectedCostMinor`, else what they cost before, else the parts to buy) and devices that reach the end of their expected life. Every line says where it comes from and whether its amount is agreed (`certain`) or a guess. A payment that shows up in several places is counted once: the other lines have the state `duplicate`. Everyday spending and fuel are not part of it. Household data, the same for every member; nothing is stored.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    response: costForecastSchema,
  }),

  costForecastChoose: defineEndpoint({
    id: "costForecastChoose",
    method: "PUT",
    path: "/api/v1/costs/forecast/choices",
    summary: "Leave a line out of the cost forecast or count it",
    description:
      "`exclude` takes a line out of the totals, `include` counts one the server took for a duplicate, null takes the decision back. It holds for the whole household and stays until it is changed. `include` changes nothing for a line that is in no total for another reason (no amount, another currency, past its expected life).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: setCostForecastChoiceRequestSchema,
    response: costForecastChoiceSchema,
  }),

  costBudgetsGet: defineEndpoint({
    id: "costBudgetsGet",
    method: "GET",
    path: "/api/v1/cost-budgets/{id}",
    summary: "Get a cost budget",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: costBudgetSchema,
    errors: ["not_found"],
  }),

  costBudgetsUpdate: defineEndpoint({
    id: "costBudgetsUpdate",
    method: "PATCH",
    path: "/api/v1/cost-budgets/{id}",
    summary: "Change a cost budget",
    description:
      "`null` for `bookId` or `category` removes that half of the scope; what is left must name a book or a category (400 on `bookId`). `active: false` keeps the budget but leaves it out of the status. A change that makes it the same as another budget is a 409.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: updateCostBudgetRequestSchema,
    response: costBudgetSchema,
    errors: ["not_found", "conflict"],
  }),

  costBudgetsDelete: defineEndpoint({
    id: "costBudgetsDelete",
    method: "DELETE",
    path: "/api/v1/cost-budgets/{id}",
    summary: "Delete a cost budget",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  costRecurrencesList: defineEndpoint({
    id: "costRecurrencesList",
    method: "GET",
    path: "/api/v1/cost-recurrences",
    summary: "List recurring costs",
    description:
      "The costs that repeat (rent, insurance, a subscription): the ones that book first, soonest `nextDate` first, then the paused and finished ones by title. `active=true` lists the ones that book, `active=false` the paused and finished ones; `bookId` narrows to one book. Not paged: there are at most 200.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: listCostRecurrencesQuerySchema,
    response: listCostRecurrencesResponseSchema,
  }),

  costRecurrencesCreate: defineEndpoint({
    id: "costRecurrencesCreate",
    method: "POST",
    path: "/api/v1/cost-recurrences",
    summary: "Set up a recurring cost",
    description:
      "The template of an entry (the fields of `POST /costs` without a date) and a rule: every `interval` months (`monthly`), quarters or years, counted from the month of `startDate`, on `dayOfMonth` (default: the day of `startDate`; a day a shorter month does not have means its last day, so 31 gives 31 January, 28 February, 31 March). The first occurrence is the first one on or after `startDate`; `endDate` (included) closes the series. The template is checked as booking would be (400 on the field for an unknown book, asset, room, payer or tag, a book that is archived, a split that does not fit, a tax class in a book without one; 400 on `endDate` when it leaves no occurrence). A scheduler books each occurrence that falls due, on its date in the household time zone, as an entry with `source: recurring`, `recurrenceId` set and no review flag; an occurrence is booked once even if the run is repeated, and a server that was down books each occurrence it missed. A `startDate` in the past is therefore booked right away, up to 120 occurrences per call. The split is worked out when an entry is booked, so a changed ownership share applies to later entries only.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: createCostRecurrenceRequestSchema,
    response: costRecurrenceSchema,
    status: 201,
    errors: ["conflict"],
  }),

  costRecurrencesGet: defineEndpoint({
    id: "costRecurrencesGet",
    method: "GET",
    path: "/api/v1/cost-recurrences/{id}",
    summary: "Get a recurring cost",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: costRecurrenceSchema,
    errors: ["not_found"],
  }),

  costRecurrencesUpdate: defineEndpoint({
    id: "costRecurrencesUpdate",
    method: "PATCH",
    path: "/api/v1/cost-recurrences/{id}",
    summary: "Change, pause or resume a recurring cost",
    description:
      "Changes the template for the entries booked from now on (the ones booked already stay as they are) and the rule. After a change of the rule the series continues after the newest occurrence that was booked. `active: false` pauses it; `active: true` on a paused one resumes it at the first occurrence on or after today, skipping what fell due meanwhile. Touching the template asks for an open book (400 on `bookId` for an archived one: move it to another); pausing or changing only the rule does not. `splitMode` `equal` without `participantIds` splits among everybody again, also for a template that was narrowed to some people. A tax class (`deductible`) means something in a tax relevant book only: moving the template to a book that is not tax relevant resets it to `unknown` unless the request sets it, and a class other than `unknown` (and other than the template's own) is a 400 on `deductible` there; entries booked from a template whose book lost its tax class get `unknown`. A new `category` brings the default of `countsAsExpense` along unless the template's value was set on purpose or the request names it, as for an entry. Occurrences already due after the change are booked right away. Any change clears `lastError`.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: updateCostRecurrenceRequestSchema,
    response: costRecurrenceSchema,
    errors: ["not_found"],
  }),

  costRecurrencesDelete: defineEndpoint({
    id: "costRecurrencesDelete",
    method: "DELETE",
    path: "/api/v1/cost-recurrences/{id}",
    summary: "Delete a recurring cost",
    description:
      "The entries it booked stay (with `source: recurring`, but no longer tied to it: `recurrenceId` becomes null).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  costRecurrencesRun: defineEndpoint({
    id: "costRecurrencesRun",
    method: "POST",
    path: "/api/v1/cost-recurrences/{id}/run-now",
    summary: "Book the next due occurrence now",
    description:
      "Books the next occurrence if it is due (on or before today in the household time zone), exactly one, so a series that is behind needs several calls; `entry` is the new entry. Nothing is booked, and `entry` is null, for a paused or finished recurring cost or one whose next occurrence is still ahead. A booking that fails (the book is archived: 400 on `bookId`) is also recorded as `lastError`. No request body.",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: runCostRecurrenceResultSchema,
    errors: ["not_found"],
    idempotencyKey: false,
  }),

  settlementsList: defineEndpoint({
    id: "settlementsList",
    method: "GET",
    path: "/api/v1/settlements",
    summary: "List recorded payments between the people",
    description:
      "Newest first by date. Filter by book (`bookId`; payments across all books are not listed then; a book that does not exist is a 404, not an empty list), year or a date range, and by a person who made or received them (`userId`, a user id or `me`). **Group books**: without `bookId` the list is the one that explains the household-wide balance (`GET /costs/balances` leaves group books out): the payments recorded in a group book are not listed, between household members too, and neither are payments with a person outside the household, so a client from before group books never meets an id it does not know. `bookId` of a group book lists its payments between household members; the payments with outside people there need `includeOutside=true`; `includeOutside=true` without `bookId` lists every payment, group books included. `userId` may also be the id of a person outside the household, which asks for the payments with outside people (`includeOutside` is then true unless the request says `false`). Payments in another currency carry `exchangeRate`, `convertedAmountMinor` and `convertedCurrency` when they were converted.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    query: listSettlementsQuerySchema,
    response: listSettlementsResponseSchema,
    errors: ["not_found"],
  }),

  settlementsCreate: defineEndpoint({
    id: "settlementsCreate",
    method: "POST",
    path: "/api/v1/settlements",
    summary: "Record a payment between two people",
    description:
      "\"Ben paid Anna 50\": `fromUserId` handed `amountMinor` over to `toUserId`. It is not a cost (no expense total counts it); it moves the balances in `GET /costs/balances`. `bookId` omitted or null settles across all books; a book may be archived (paying back a closed trip is the normal order). `currency` defaults to the household's, `date` to today. The two people must differ and be household members (400 on the field otherwise). A repeated `idempotencyKey` (unique per person who records, whatever credential they use) returns the first payment with status 200 and records nothing; the same key for a different payment (other people, amount, currency or book) is a 409 `conflict` with `details.code` `idempotency_key_reused`; once the payment is deleted its key is free again. **People outside the household**: a side may be a person outside the household of a group book (`fromParticipantId`, `toParticipantId`; exactly one of `...UserId` and `...ParticipantId` per side); it needs the group book in `bookId` (400 on `bookId`) and both people must belong to that book (400 on the field that names them). The answer has `fromParticipantId` and `toParticipantId` with `fromOutside` and `toOutside`, while `fromUserId` and `toUserId` always hold the person's id (the participant id for a person outside the household). **Other currency**: `exchangeRate` or `convertedAmountMinor` freezes the conversion into the household currency as on `POST /costs` (at most one, only for a currency other than the household's; 400 on the field) and the payment then moves the balances by the converted amount (`exchangeRate`, `convertedAmountMinor` and `convertedCurrency` in the answer); without one it stays out of them and counts in `otherCurrencyCount`. A retry with the same key also compares the conversion as far as it names one. **Who may**: the person who receives the payment (`toUserId` is the caller), any household member when the receiver is a person outside the household of a group book (`toParticipantId`; nobody else could confirm the money arrived), and an administrator. Anybody else gets a 403 `forbidden` with `details.code` `settlement_receiver_only`, before the rest of the request is looked at (a retry's key included).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    body: createSettlementRequestSchema,
    response: settlementSchema,
    status: 201,
    errors: ["conflict"],
  }),

  settlementsGet: defineEndpoint({
    id: "settlementsGet",
    method: "GET",
    path: "/api/v1/settlements/{id}",
    summary: "Get a recorded payment",
    description:
      "Every member can read every payment. `canEdit` says whether the caller may change or delete it (`PATCH`, `DELETE`): the person who receives it, anybody for a payment to a person outside the household, an administrator. A server from before the rule leaves the field out; read that as allowed.",
    tags: ["costs"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: settlementSchema,
    errors: ["not_found"],
  }),

  settlementsUpdate: defineEndpoint({
    id: "settlementsUpdate",
    method: "PATCH",
    path: "/api/v1/settlements/{id}",
    summary: "Change a recorded payment",
    description:
      "Naming a person on a side (`fromUserId` or `fromParticipantId`, never both) replaces that side; the people are checked against the book the payment has after the change (a person outside the household needs a group book that has them). `exchangeRate` and `convertedAmountMinor` (at most one) set the frozen conversion, `null` for either removes it; without them it stays while the amount and the currency stay, converts a changed amount again at its own rate (400 on `amountMinor` when that gives zero or too much) and goes with a change of currency. The same rule as `POST /settlements` holds for the payment as it is (the existing receiver, or any member for a person outside the household, or an administrator: else 403 `settlement_receiver_only`) **and** as it would be after the change, so a payment cannot be handed to another receiver by anybody but an administrator (a 400 for a missing person or a book that does not fit comes before the second check).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: updateSettlementRequestSchema,
    response: settlementSchema,
    errors: ["not_found"],
  }),

  settlementsDelete: defineEndpoint({
    id: "settlementsDelete",
    method: "DELETE",
    path: "/api/v1/settlements/{id}",
    summary: "Delete a recorded payment",
    description:
      "The balances move back: the payment counts as never made. Only the person who receives it, any member for a payment to a person outside the household, or an administrator may delete it (else 403 `settlement_receiver_only`).",
    tags: ["costs"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  financeSuggestionsList: defineEndpoint({
    id: "financeSuggestionsList",
    method: "GET",
    path: "/api/v1/finance/suggestions",
    summary: "Your suggestions from the connected finance app",
    description:
      "Costs, assets, bill tasks and links the finance provider offers, waiting for a decision (`status` defaults to `pending`). A `link` is a transaction that looks like a cost entry somebody booked by hand (same amount and currency, booked at most 3 days from the entry's date, similar payee or title, paid by you, not tied to a finance item yet; found when the transaction is offered or, when the transaction was waiting as a cost already, when such an entry is booked later): its payload carries the `entryId`, the `entry` as it is now (null if it was deleted) and the `transaction`. Accepting it ties the entry to the transaction instead of booking a second entry; dismissing it offers the transaction as a normal cost suggestion. Strictly your own: no other member sees them, and other members' suggestions are never listed or reachable by id.",
    tags: ["finance"],
    auth: "both",
    scopes: ["read"],
    query: listFinanceSuggestionsQuerySchema,
    response: listFinanceSuggestionsResponseSchema,
  }),

  financeSuggestionsAccept: defineEndpoint({
    id: "financeSuggestionsAccept",
    method: "POST",
    path: "/api/v1/finance/suggestions/{id}/accept",
    summary: "Accept a suggestion",
    description:
      "Creates the cost entry (paid by you, in the book the body names with `bookId`, else the one offered with the suggestion (`payload.bookId`, set by the connection's settings) while it is open, else the default book; split as that book says unless the body says otherwise), the asset or the bill task. The body may override book, category, title, split (`participantIds` narrow an equal split), asset link and so on; fields of another kind are a 400. `tagIds` (a cost only) label the entry. `receiptTaskId` (a cost only) books the entry for a task of the receipt queue like `POST /costs` does; a task that is not waiting any more is a 409 and the suggestion stays pending. Accepting a `link` takes no body fields: the entry named in its payload remembers the transaction (so it is never booked twice and the finance app gets its back-link), nothing new is booked, and the answer's entity is that entry; 409 when the entry was deleted, is tied to a finance item already or no longer has the transaction's amount and currency (dismiss the link then). Accepting twice is a 409. A 409 carries `details.code` where it tells: `suggestion_decided` (accepted or dismissed already, or the transaction is booked), `entry_tied` (a link's entry is tied to a finance item already) or `receipt_task_closed`.",
    tags: ["finance"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: acceptFinanceSuggestionRequestSchema,
    response: acceptFinanceSuggestionResponseSchema,
    errors: ["not_found", "conflict"],
  }),

  financeSuggestionsDismiss: defineEndpoint({
    id: "financeSuggestionsDismiss",
    method: "POST",
    path: "/api/v1/finance/suggestions/{id}/dismiss",
    summary: "Dismiss a suggestion",
    description:
      'A dismissed suggestion is never offered again, except a `link`: dismissing it means "not that entry", so its transaction comes back as a normal cost suggestion. Dismissing an accepted one is a 409 with `details.code` `suggestion_decided`.',
    tags: ["finance"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: financeSuggestionSchema,
    errors: ["not_found", "conflict"],
  }),

  financeMatches: defineEndpoint({
    id: "financeMatches",
    method: "GET",
    path: "/api/v1/finance/matches",
    summary: "Your pending cost suggestions that match an entry being typed",
    description:
      'For the cost form: `amountMinor` (signed like `POST /costs`), `currency` (default: the household\'s) and `date` of the entry being typed. Answers your own pending cost suggestions from the finance app with the same amount and currency booked at most 3 days from `date`, nearest date first (at most 20), so the form can offer "tie to bank transaction"; send the chosen id as `financeSuggestionId` to `POST /costs` or `PATCH /costs/{id}`. Strictly your own.',
    tags: ["finance"],
    auth: "both",
    scopes: ["read"],
    query: financeMatchesQuerySchema,
    response: financeMatchesResponseSchema,
  }),

  financeSync: defineEndpoint({
    id: "financeSync",
    method: "POST",
    path: "/api/v1/finance/sync",
    summary: "Sync your finance connection now",
    description:
      "Runs one sync of your own connection (404 without one). A provider that cannot be reached is a normal answer (`ok: false` with an error code), not an HTTP error.",
    tags: ["finance"],
    auth: "both",
    scopes: ["costs:write"],
    response: financeSyncResponseSchema,
    errors: ["not_found"],
    idempotencyKey: false,
  }),

  defectsList: defineEndpoint({
    id: "defectsList",
    method: "GET",
    path: "/api/v1/defects",
    summary: "List defects",
    description:
      "Defects that still need attention come first, by deadline (none last), then by number. Filter by status (or active=true for open, reported and in progress), severity, room, asset or a search text.",
    tags: ["defects"],
    auth: "both",
    scopes: ["read"],
    query: listDefectsQuerySchema,
    response: listDefectsResponseSchema,
  }),

  defectsCreate: defineEndpoint({
    id: "defectsCreate",
    method: "POST",
    path: "/api/v1/defects",
    summary: "Record a defect",
    description:
      "Without deadlineDate the deadline is the household's handover date plus its defect deadline months, when a handover date is set. A deadline creates a reminder task.",
    tags: ["defects"],
    auth: "both",
    scopes: ["write"],
    body: createDefectRequestSchema,
    response: defectSchema,
    status: 201,
  }),

  defectsExport: defineEndpoint({
    id: "defectsExport",
    method: "GET",
    path: "/api/v1/defects/export.pdf",
    summary: "Defect list as a PDF",
    description:
      "An A4 document: a table of the defects (filtered by status and room) and the history of each one. Language follows the caller's account.",
    tags: ["defects"],
    auth: "both",
    scopes: ["read"],
    query: exportDefectsQuerySchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: ["application/pdf"],
  }),

  defectsGet: defineEndpoint({
    id: "defectsGet",
    method: "GET",
    path: "/api/v1/defects/{id}",
    summary: "Get a defect with its events",
    tags: ["defects"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: defectDetailSchema,
    errors: ["not_found"],
  }),

  defectsUpdate: defineEndpoint({
    id: "defectsUpdate",
    method: "PATCH",
    path: "/api/v1/defects/{id}",
    summary: "Update a defect",
    description:
      "The status has its own endpoint. Changing the deadline updates the reminder task.",
    tags: ["defects"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateDefectRequestSchema,
    response: defectSchema,
    errors: ["not_found"],
  }),

  defectsDelete: defineEndpoint({
    id: "defectsDelete",
    method: "DELETE",
    path: "/api/v1/defects/{id}",
    summary: "Delete a defect",
    description:
      "Events, comments and the reminder task go with it. Close a defect (fixed, rejected) to keep the history.",
    tags: ["defects"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  defectsStatus: defineEndpoint({
    id: "defectsStatus",
    method: "POST",
    path: "/api/v1/defects/{id}/status",
    summary: "Change the status of a defect",
    description:
      "From open, reported or in progress to any other status; fixed and rejected defects can only be reopened. Every change is written to the defect's events. Fixed and rejected archive the reminder task, reopening restores it.",
    tags: ["defects"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: changeDefectStatusRequestSchema,
    response: defectDetailSchema,
    errors: ["not_found", "conflict"],
  }),

  defectsAddEvent: defineEndpoint({
    id: "defectsAddEvent",
    method: "POST",
    path: "/api/v1/defects/{id}/events",
    summary: "Note correspondence on a defect",
    description:
      "Adds a correspondence entry (a letter sent or received) to the defect's history. Remarks use the generic comments endpoints.",
    tags: ["defects"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: addDefectEventRequestSchema,
    response: defectEventSchema,
    status: 201,
    errors: ["not_found"],
  }),

  defectsTimeline: defineEndpoint({
    id: "defectsTimeline",
    method: "GET",
    path: "/api/v1/defects/{id}/timeline",
    summary: "Events and comments of a defect, oldest first",
    tags: ["defects"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: defectTimelineResponseSchema,
    errors: ["not_found"],
  }),

  insurancePoliciesList: defineEndpoint({
    id: "insurancePoliciesList",
    method: "GET",
    path: "/api/v1/insurance-policies",
    summary: "List insurance policies",
    description:
      "Active policies by cancellation deadline (those without one last), then title. Filter by covered asset, type and a text (q: title, policy number or the insurer's name); archived=true lists the archived ones instead. Every policy carries the assets it covers, the insurer's name, the premium normalised to a year and the cancellation deadline derived from the end date and the notice period.",
    tags: ["insurance"],
    auth: "both",
    scopes: ["read"],
    query: listInsurancePoliciesQuerySchema,
    response: listInsurancePoliciesResponseSchema,
  }),

  insurancePoliciesCreate: defineEndpoint({
    id: "insurancePoliciesCreate",
    method: "POST",
    path: "/api/v1/insurance-policies",
    summary: "Create an insurance policy",
    description:
      "currency defaults to the household's. A policy that renews by itself (renewal auto) with an end date and a notice period gets a cancellation deadline and keeps a reminder task due on that day. endDate is the last day of cover.",
    tags: ["insurance"],
    auth: "both",
    scopes: ["write"],
    body: createInsurancePolicyRequestSchema,
    response: insurancePolicySchema,
    status: 201,
  }),

  insurancePoliciesGet: defineEndpoint({
    id: "insurancePoliciesGet",
    method: "GET",
    path: "/api/v1/insurance-policies/{id}",
    summary: "Get an insurance policy",
    tags: ["insurance"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: insurancePolicySchema,
    errors: ["not_found"],
  }),

  insurancePoliciesUpdate: defineEndpoint({
    id: "insurancePoliciesUpdate",
    method: "PATCH",
    path: "/api/v1/insurance-policies/{id}",
    summary: "Update an insurance policy",
    description:
      "assetIds replaces the covered assets; archived archives or restores the policy (its reminder task follows). After an automatic renewal, move endDate to the end of the next term: the cancellation deadline and the reminder follow.",
    tags: ["insurance"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateInsurancePolicyRequestSchema,
    response: insurancePolicySchema,
    errors: ["not_found"],
  }),

  insurancePoliciesDelete: defineEndpoint({
    id: "insurancePoliciesDelete",
    method: "DELETE",
    path: "/api/v1/insurance-policies/{id}",
    summary: "Delete an insurance policy",
    description:
      "Comments, attachments, document links and reminder tasks go with it. Archive the policy to keep it.",
    tags: ["insurance"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  assetInsurancePoliciesList: defineEndpoint({
    id: "assetInsurancePoliciesList",
    method: "GET",
    path: "/api/v1/assets/{id}/insurance-policies",
    summary: "Insurance policies that cover an asset",
    description:
      "The same policies as GET /insurance-policies?assetId=, for the asset page; 404 for an unknown asset. Active policies unless archived=true.",
    tags: ["insurance", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: assetInsurancePoliciesQuerySchema,
    response: listInsurancePoliciesResponseSchema,
    errors: ["not_found"],
  }),

  assetNotesList: defineEndpoint({
    id: "assetNotesList",
    method: "GET",
    path: "/api/v1/assets/{id}/notes",
    summary: "Notes on an asset for the next appointment",
    description:
      'Small issues to mention at the next service appointment ("brakes squeak"), newest first. status: open (default), resolved or all.',
    tags: ["asset-notes", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: listAssetNotesQuerySchema,
    response: listAssetNotesResponseSchema,
    errors: ["not_found"],
  }),

  assetNotesCreate: defineEndpoint({
    id: "assetNotesCreate",
    method: "POST",
    path: "/api/v1/assets/{id}/notes",
    summary: "Add a note to an asset",
    description:
      "A photo of the issue is an attachment of the owner type asset_note.",
    tags: ["asset-notes", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: createAssetNoteRequestSchema,
    response: assetNoteSchema,
    status: 201,
    errors: ["not_found"],
  }),

  assetNotesUpdate: defineEndpoint({
    id: "assetNotesUpdate",
    method: "PATCH",
    path: "/api/v1/asset-notes/{id}",
    summary: "Change the text of a note, resolve or reopen it",
    description:
      "status resolved records who resolved it and when; open reopens it and forgets the service log entry that had addressed it. A service log entry resolves notes itself (resolvedNoteIds).",
    tags: ["asset-notes"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateAssetNoteRequestSchema,
    response: assetNoteSchema,
    errors: ["not_found"],
  }),

  assetNotesDelete: defineEndpoint({
    id: "assetNotesDelete",
    method: "DELETE",
    path: "/api/v1/asset-notes/{id}",
    summary: "Delete a note",
    description: "Its attachments go with it. Resolve a note to keep it.",
    tags: ["asset-notes"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  assetNotesToDefect: defineEndpoint({
    id: "assetNotesToDefect",
    method: "POST",
    path: "/api/v1/asset-notes/{id}/to-defect",
    summary: "Turn a note into a defect",
    description:
      "Creates a defect on the note's asset (title from the first line, description the whole text, discovered the day the note was written, no deadline) and marks the note resolved with a link to it, in one transaction. Answers with both. 409 when the note already is a defect.",
    tags: ["asset-notes", "defects"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: assetNoteToDefectResponseSchema,
    status: 201,
    errors: ["not_found", "conflict"],
  }),

  appointmentsList: defineEndpoint({
    id: "appointmentsList",
    method: "GET",
    path: "/api/v1/appointments",
    summary: "List appointments",
    description:
      "Appointments of the household (service visits, inspections, deliveries), soonest first. `from` and `to` are days in the household time zone, both included: an appointment is listed when it overlaps one of them (a timed one counts on every day it touches). Filter by asset, task, contact and status; without a status every status is listed. Dates are YYYY-MM-DD, instants UTC ISO strings. All-day appointments carry startDate/endDate (the last day included) and no instants, timed ones the reverse.",
    tags: ["appointments"],
    auth: "both",
    scopes: ["read"],
    query: listAppointmentsQuerySchema,
    response: listAppointmentsResponseSchema,
  }),

  appointmentsCreate: defineEndpoint({
    id: "appointmentsCreate",
    method: "POST",
    path: "/api/v1/appointments",
    summary: "Create an appointment",
    description:
      "A timed appointment needs startsAt (endsAt defaults to an hour later); an all-day one needs allDay true and startDate (endDate defaults to the same day, the last day included). The fields of the other kind are refused, the end must come after the start and an appointment lasts at most 14 days (a timed one may run an hour over, which is what 14 calendar days have more when the clocks go back). It can belong to a task (taskId, optionally the occurrenceKey it is for; without one the occurrence the task shows now is recorded, none for a task that shows none), a device and a contact; the asset defaults to the task's asset. It starts as planned. 400 field errors name the offending field (`taskId`, `assetId`, `contactId` when they do not exist).",
    tags: ["appointments"],
    auth: "both",
    scopes: ["write"],
    body: createAppointmentRequestSchema,
    response: appointmentSchema,
    status: 201,
  }),

  appointmentsGet: defineEndpoint({
    id: "appointmentsGet",
    method: "GET",
    path: "/api/v1/appointments/{id}",
    summary: "Get an appointment",
    tags: ["appointments"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: appointmentSchema,
    errors: ["not_found"],
  }),

  appointmentsUpdate: defineEndpoint({
    id: "appointmentsUpdate",
    method: "PATCH",
    path: "/api/v1/appointments/{id}",
    summary: "Change an appointment",
    description:
      "Changes only the fields given. allDay switches between timed and all-day (then the new kind's start is required); otherwise the fields must fit the appointment as it is and the whole must stay valid, so moving only the start of a timed appointment to after its end is a 400 on endsAt. Changing the task records the occurrence the new task shows now as the occurrenceKey, unless one is sent; sending occurrenceKey null for the same task removes it. Cancel an appointment by setting status to cancelled, reopen it with planned. Setting status to done records the status only; POST /appointments/{id}/complete also completes the task. A request that changes nothing leaves updatedAt alone.",
    tags: ["appointments"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateAppointmentRequestSchema,
    response: appointmentSchema,
    errors: ["not_found"],
  }),

  appointmentsDelete: defineEndpoint({
    id: "appointmentsDelete",
    method: "DELETE",
    path: "/api/v1/appointments/{id}",
    summary: "Delete an appointment",
    description:
      "Comments and attachments go with it. Cancel it instead to keep it.",
    tags: ["appointments"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  appointmentsComplete: defineEndpoint({
    id: "appointmentsComplete",
    method: "POST",
    path: "/api/v1/appointments/{id}/complete",
    summary: "Mark an appointment done",
    description:
      "Sets the status to done and, when the appointment belongs to a task, completes the occurrence the appointment is for (its occurrenceKey, recorded when it got the task) as the caller, with the idempotency key `appointment:<id>`: repeating the request completes nothing twice and answers with the first completion and replayed true. Always answers 200; send `{}` when there is no note or date to give. Browser sessions are attributed as manual, API tokens by their kind. The task is left alone (completion null) when it is archived or when that occurrence has been settled meanwhile (the task shows another occurrence, or reports this one as completed, skipped or acknowledged), so the work is never counted twice and no cycle is skipped. An appointment without an occurrenceKey (its task showed none, or it was removed) completes the occurrence the task shows only if that is dated and fell due on or before the last day of the appointment. A cancelled appointment is a 409. Undoing the task's completion later (DELETE /completions/{id}) does not reopen the appointment, and reopening the appointment does not undo the completion.",
    tags: ["appointments", "tasks"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: completeAppointmentRequestSchema,
    response: completeAppointmentResponseSchema,
    errors: ["not_found", "conflict"],
  }),

  warrantiesList: defineEndpoint({
    id: "warrantiesList",
    method: "GET",
    path: "/api/v1/warranties",
    summary: "Warranty overview",
    description:
      "Assets with a warranty date, by the day the warranty ends (the later of warrantyUntil and warrantyExtendedUntil). Status: expired once that day has passed, expiring within 90 days, otherwise valid.",
    tags: ["warranties"],
    auth: "both",
    scopes: ["read"],
    query: listWarrantiesQuerySchema,
    response: listWarrantiesResponseSchema,
  }),

  commentsList: defineEndpoint({
    id: "commentsList",
    method: "GET",
    path: "/api/v1/comments",
    summary: "Comments on a task, defect, asset or other entity",
    description:
      "Oldest first. Deleted comments stay in the thread with an empty body and deleted=true.",
    tags: ["comments"],
    auth: "both",
    scopes: ["read"],
    query: listCommentsQuerySchema,
    response: listCommentsResponseSchema,
    errors: ["not_found"],
  }),

  commentsCreate: defineEndpoint({
    id: "commentsCreate",
    method: "POST",
    path: "/api/v1/comments",
    summary: "Add a comment",
    description:
      "The other household members involved get an in-app notification.",
    tags: ["comments"],
    auth: "both",
    scopes: ["write"],
    body: createCommentRequestSchema,
    response: commentSchema,
    status: 201,
    errors: ["not_found"],
  }),

  commentsUpdate: defineEndpoint({
    id: "commentsUpdate",
    method: "PATCH",
    path: "/api/v1/comments/{id}",
    summary: "Edit a comment",
    description:
      "Only its author may edit, at any time; the edit time is recorded. Deleted comments cannot be edited.",
    tags: ["comments"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateCommentRequestSchema,
    response: commentSchema,
    errors: ["not_found", "forbidden", "conflict"],
  }),

  commentsDelete: defineEndpoint({
    id: "commentsDelete",
    method: "DELETE",
    path: "/api/v1/comments/{id}",
    summary: "Delete a comment",
    description:
      "Its author or an administrator may delete. The comment stays in the thread as deleted; deleting twice is not an error.",
    tags: ["comments"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found", "forbidden"],
  }),

  assetHintsList: defineEndpoint({
    id: "assetHintsList",
    method: "GET",
    path: "/api/v1/assets/{id}/hints",
    summary: "Care hints of an asset",
    description: "Pinned hints first, then by sort order and creation time.",
    tags: ["hints", "assets"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: paginationQueryOnlySchema,
    response: listAssetHintsResponseSchema,
    errors: ["not_found"],
  }),

  assetHintsCreate: defineEndpoint({
    id: "assetHintsCreate",
    method: "POST",
    path: "/api/v1/assets/{id}/hints",
    summary: "Add a care hint to an asset",
    description:
      "A hint is a tip, rule or warning for using or caring for the device. It may link a recurring task and carry a signal reaction (stored; an adapter carries it out). Without sortOrder it goes to the end.",
    tags: ["hints", "assets"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: createHintRequestSchema,
    response: hintSchema,
    status: 201,
    errors: ["not_found"],
  }),

  hintsList: defineEndpoint({
    id: "hintsList",
    method: "GET",
    path: "/api/v1/hints",
    summary: "List care hints across assets",
    description:
      "Filter by asset, kind or reactive=true (hints with a signal reaction). Archived assets' hints are left out.",
    tags: ["hints"],
    auth: "both",
    scopes: ["read"],
    query: listHintsQuerySchema,
    response: listAssetHintsResponseSchema,
  }),

  hintsGet: defineEndpoint({
    id: "hintsGet",
    method: "GET",
    path: "/api/v1/hints/{id}",
    summary: "Get a care hint",
    tags: ["hints"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: hintSchema,
    errors: ["not_found"],
  }),

  hintsUpdate: defineEndpoint({
    id: "hintsUpdate",
    method: "PATCH",
    path: "/api/v1/hints/{id}",
    summary: "Update a care hint",
    description: "Reorder by changing sortOrder; pin with pinned.",
    tags: ["hints"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateHintRequestSchema,
    response: hintSchema,
    errors: ["not_found"],
  }),

  hintsDelete: defineEndpoint({
    id: "hintsDelete",
    method: "DELETE",
    path: "/api/v1/hints/{id}",
    summary: "Delete a care hint",
    description: "Its comments go with it; a linked task stays.",
    tags: ["hints"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),
  pagesList: defineEndpoint({
    id: "pagesList",
    method: "GET",
    path: "/api/v1/pages",
    summary: "List documentation pages",
    description:
      "Pinned first, then by sortOrder and title; with q, best match first. q is a full-text search over title and text (secret blocks excluded); archived pages are never found by it. Archived pages are left out unless includeArchived=true.",
    tags: ["docs"],
    auth: "both",
    scopes: ["read"],
    query: listPagesQuerySchema,
    response: listPagesResponseSchema,
  }),

  pagesCreate: defineEndpoint({
    id: "pagesCreate",
    method: "POST",
    path: "/api/v1/pages",
    summary: "Create a documentation page",
    description:
      "The markdown is rendered before the response (member and guest HTML, plain text, headings). 400 `invalid_request` with `details.code` `too_large` (over 200 KB) or `too_complex` (rendering it would take too long) when it cannot be rendered. Writes revision 1. `attachment:<id>` links and images resolve to attachments, `[[slug]]` and `[[slug|label]]` to `/docs/<slug>`.",
    tags: ["docs"],
    auth: "both",
    scopes: ["docs:write"],
    body: createPageRequestSchema,
    maxBodyBytes: MAX_MARKDOWN_REQUEST_BYTES,
    response: docPageSchema,
    status: 201,
    errors: ["conflict"],
  }),

  pagesPreview: defineEndpoint({
    id: "pagesPreview",
    method: "POST",
    path: "/api/v1/pages/preview",
    summary: "Render markdown for the editor preview",
    description:
      "Renders as a member sees the page (secret blocks shown). Nothing is stored. Same size and complexity limits as saving; rate limited per user (429 `rate_limited`).",
    tags: ["docs"],
    auth: "both",
    scopes: ["docs:write"],
    body: previewPageRequestSchema,
    maxBodyBytes: MAX_MARKDOWN_REQUEST_BYTES,
    response: previewPageResponseSchema,
    errors: ["rate_limited"],
    idempotencyKey: false,
  }),

  pagesGet: defineEndpoint({
    id: "pagesGet",
    method: "GET",
    path: "/api/v1/pages/{slug}",
    summary: "Get a documentation page",
    description:
      "Markdown source, rendered HTML for members (secret blocks included), headings, revision number and backlinks.",
    tags: ["docs"],
    auth: "both",
    scopes: ["read"],
    params: pageParamsSchema,
    response: docPageSchema,
    errors: ["not_found"],
  }),

  pagesUpdate: defineEndpoint({
    id: "pagesUpdate",
    method: "PATCH",
    path: "/api/v1/pages/{slug}",
    summary: "Edit, move, pin or archive a page",
    description:
      "`rev` is the revision the client edited; when the page has moved on the answer is 409 `conflict` with `details.currentRev`. Every successful save writes a revision (the last 50 are kept). Changing the slug does not rewrite `[[links]]` in other pages.",
    tags: ["docs"],
    auth: "both",
    scopes: ["docs:write"],
    params: pageParamsSchema,
    body: updatePageRequestSchema,
    maxBodyBytes: MAX_MARKDOWN_REQUEST_BYTES,
    response: docPageSchema,
    errors: ["not_found", "conflict"],
  }),

  pagesDelete: defineEndpoint({
    id: "pagesDelete",
    method: "DELETE",
    path: "/api/v1/pages/{slug}",
    summary: "Delete a page",
    description:
      "Removes the page with its revisions and attachments. Archive instead to keep it.",
    tags: ["docs"],
    auth: "both",
    scopes: ["docs:write"],
    params: pageParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  pageRevisionsList: defineEndpoint({
    id: "pageRevisionsList",
    method: "GET",
    path: "/api/v1/pages/{slug}/revisions",
    summary: "Revision history of a page, newest first",
    description: "The last 50 saved states (no markdown; fetch one for that).",
    tags: ["docs"],
    auth: "both",
    scopes: ["read"],
    params: pageParamsSchema,
    response: listRevisionsResponseSchema,
    errors: ["not_found"],
  }),

  pageRevisionsGet: defineEndpoint({
    id: "pageRevisionsGet",
    method: "GET",
    path: "/api/v1/pages/{slug}/revisions/{rev}",
    summary: "One saved state of a page, with its markdown",
    tags: ["docs"],
    auth: "both",
    scopes: ["read"],
    params: pageRevisionParamsSchema,
    response: pageRevisionSchema,
    errors: ["not_found"],
  }),

  pageRevisionsRestore: defineEndpoint({
    id: "pageRevisionsRestore",
    method: "POST",
    path: "/api/v1/pages/{slug}/revisions/{rev}/restore",
    summary: "Make an earlier revision the current one",
    description:
      "Saves the title and markdown of that revision as a new revision (history is never rewritten, so nothing is lost). Returns the page.",
    tags: ["docs"],
    auth: "both",
    scopes: ["docs:write"],
    params: pageRevisionParamsSchema,
    response: docPageSchema,
    errors: ["not_found"],
  }),

  search: defineEndpoint({
    id: "search",
    method: "GET",
    path: "/api/v1/search",
    summary:
      "Search pages, assets, rooms, tasks, defects, contacts, parts, care hints, costs and more",
    description:
      "Full-text search, best match first; every word is matched at the start of a word, then inside a word (`reifen` finds `Winterreifen`), and, for a word that is nowhere, with one typo (from 4 letters on) or two (from 9 on). Cost entries, recurring costs and budgets are left out unless `costs=true` or their `type` asks for them, because older apps do not know these kinds; a caller must skip kinds it does not know. Without `type` the cost entries, budgets and documents each have the `limit` for themselves and follow the other hits, so `items` can hold more than `limit`; cost entries are ordered by date, the newest first. Archived pages, assets, tasks and parts are not searched. Searched fields: titles and names, plus page text, device data and notes, descriptions, a defect's location, a contact's company and notes (never phone, e-mail or address), a part's number, supplier and notes, a hint's text, a cost entry's and a recurring cost's payee and notes; a budget by its category (in the caller's language) and book. Pages are searched without their secret blocks, and every other free text is cut off at the first `:::` block when it mentions a secret, so a snippet never contains secret text. Snippets are plain text. `url` is the app path of the hit.",
    tags: ["search"],
    auth: "both",
    scopes: ["read"],
    query: searchQuerySchema,
    response: searchResponseSchema,
  }),

  attachmentsUpload: defineEndpoint({
    id: "attachmentsUpload",
    method: "POST",
    path: "/api/v1/attachments",
    summary: "Upload a file to an owner",
    description:
      "multipart/form-data with `file`, `ownerType`, `ownerId`, optional `caption` and `guestVisible`. JPEG, PNG and WebP images are re-encoded (metadata removed, orientation applied, longest side capped) and get a thumbnail; PDFs are stored as uploaded. At most 25 MiB. Errors are 400/413/415 `invalid_request` with `details.code`: `empty`, `too_large` (413), `unsupported_type` (415), `unsupported_heic` (415), `corrupt_image`, `image_too_large` (413); an unknown or unsupported owner is a field error on `ownerId` or `ownerType`. Attaching to a page needs the `docs:write` scope, to a cost entry `costs:write`. The owner type `ai_task` is refused (400 on `ownerType`): a task of the receipt queue gets its file from `POST /ai-tasks`.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["write"],
    body: uploadAttachmentRequestSchema,
    bodyType: "multipart",
    maxBodyBytes: MAX_UPLOAD_REQUEST_BYTES,
    response: attachmentSchema,
    status: 201,
  }),

  attachmentsFromUrl: defineEndpoint({
    id: "attachmentsFromUrl",
    method: "POST",
    path: "/api/v1/attachments/from-url",
    summary: "Attach a file found on the web to an owner",
    description:
      "JSON `{ownerType, ownerId, url, caption?, guestVisible?}`. The server downloads the file at `url` and stores it exactly like an upload (`POST /attachments`): the same owners and the same scope rules (a page needs `docs:write`, a cost entry `costs:write`; the owner type `ai_task` is refused), the type is detected from the bytes (JPEG, PNG and WebP images are re-encoded and lose their metadata, PDFs are stored as they are; anything else is refused), at most 25 MiB, and the same `invalid_request` errors with `details.code` as an upload (`empty`, `unsupported_type`, `unsupported_heic`, `corrupt_image`, `image_too_large`). The owner is checked before anything is fetched. Because the server connects to an address it was given, only public ones are fetched: `http` or `https`, no user name or password, the standard ports (80 and 443), and a host that is, or resolves to, public internet addresses only (every address a name resolves to is checked; loopback, private networks, carrier-grade NAT, link-local, unique local, multicast, unspecified and reserved ranges, the cloud metadata endpoints and their IPv4-mapped and NAT64 spellings are refused). Each name is resolved once per request, and the connection is made to one of the addresses that were checked (the name travels as the `Host` header and, for https, as the name the certificate must be valid for), so a name that answers differently the next time (DNS rebinding) cannot lead the server to an address that was refused. Redirects are followed by hand, at most 3, and each hop is checked and connected to the same way. One timeout of 15 seconds covers the whole download, name lookups included, which is read with a cap and stops at 25 MiB. The request carries `Accept` for images and PDFs and the user agent `hauswart/<version>` and nothing of the household. A download that fails is a 400 field error on `url` whose `details.code` is `blocked_host` (the text of the address, or of a redirect, is not allowed: not http or https, a user name or password, a port other than 80 and 443, `localhost`, or an address that is not public), `unreachable` (the address could not be reached: the name does not resolve or resolves to addresses that are not public, the connection or TLS failed, or the time ran out; these are one answer with one sentence on purpose, so that it does not tell which names resolve inside the network), `upstream_status` (the server answered with an error; `details.status` is its status), `too_large` (more than 25 MiB) or `too_many_redirects`. Answers the attachment, as an upload does.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["write"],
    body: attachFromUrlRequestSchema,
    response: attachmentSchema,
    status: 201,
  }),

  attachmentsList: defineEndpoint({
    id: "attachmentsList",
    method: "GET",
    path: "/api/v1/attachments",
    summary: "List the attachments of an owner",
    description: "Oldest first.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["read"],
    query: listAttachmentsQuerySchema,
    response: listAttachmentsResponseSchema,
  }),

  attachmentsGet: defineEndpoint({
    id: "attachmentsGet",
    method: "GET",
    path: "/api/v1/attachments/{id}",
    summary: "Attachment metadata",
    tags: ["attachments"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: attachmentSchema,
    errors: ["not_found"],
  }),

  attachmentsUpdate: defineEndpoint({
    id: "attachmentsUpdate",
    method: "PATCH",
    path: "/api/v1/attachments/{id}",
    summary: "Change the caption or the guest visibility",
    description:
      "Pages that embed the attachment are rendered again. Needs `docs:write` when the owner is a page.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateAttachmentRequestSchema,
    response: attachmentSchema,
    errors: ["not_found"],
  }),

  attachmentsDelete: defineEndpoint({
    id: "attachmentsDelete",
    method: "DELETE",
    path: "/api/v1/attachments/{id}",
    summary: "Delete an attachment",
    description:
      "Removes the row and, when nothing else uses the stored file, the file (a file stored less than a minute ago is kept until the next cleanup). An asset photo pointing at it is cleared. Pages that embed it are rendered again. Needs `docs:write` when the owner is a page. The file of an open task of the receipt queue (owner type `ai_task`) is a 409 `conflict`: delete the task instead.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found", "conflict"],
  }),

  attachmentsContent: defineEndpoint({
    id: "attachmentsContent",
    method: "GET",
    path: "/api/v1/attachments/{id}/content",
    summary: "The file itself",
    description:
      "Streams the stored bytes with their detected content type: images and PDFs inline, `?download=1` as a download. Sent with `nosniff`, a restrictive CSP, an ETag (`If-None-Match` answers 304) and `Cache-Control: private, max-age=31536000, immutable`. Works for `<img src>` with the session cookie.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: attachmentContentQuerySchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: [...ATTACHMENT_CONTENT_TYPES, "application/octet-stream"],
    errors: ["not_found"],
  }),

  attachmentsPreview: defineEndpoint({
    id: "attachmentsPreview",
    method: "GET",
    path: "/api/v1/attachments/{id}/preview",
    summary: "An attachment sized for an assistant to read",
    description:
      "The file as something that reads it takes it in, for any attachment (of a device, a page, a task, a receipt, ...). An image is sent as it is stored when its longest side is at most 1600 px and it is at most 1.5 MB, else scaled down and sent as JPEG (a very long, narrow image may keep up to 3200 px on its long side so that its text stays legible). A PDF without `pages` is sent as stored when it is at most 4 MiB, otherwise the answer is a 400 `invalid_request` with `details.code` `too_large` and `details.pageCount`, the number of its pages, so that a range can be asked for. With `pages` (`3` or `3-8`, counted from 1, at most 20 pages) the answer is a PDF of only those pages: a range that reaches past the end is a 400 on `pages` (`details.code` `out_of_range`, `details.pageCount`), `pages` for an image is a 400 on `pages` (`details.code` `not_a_pdf`). A PDF that cannot be opened (encrypted, damaged, or built so that reading it takes more time or memory than a read may use) is a 400 `details.code` `unreadable` when pages are asked for and when it is over 4 MiB; a smaller one is still sent whole. PDFs are read in a process of their own with a time and memory limit; when the server has no room for another read at the moment, a request for pages and a PDF over 4 MiB are answered with a 503 (`internal`, `details.code` `unavailable`: try again) and a smaller PDF is sent whole without a page count. The header `X-Page-Count` carries the number of pages of the whole stored PDF (left out for images, and for a PDF that cannot be opened). Sent with `nosniff`, an `ETag` and `Cache-Control: private, no-cache` (a copy is kept but asked about every time: `If-None-Match` answers 304); use `GET /attachments/{id}/content` for the original file.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    query: attachmentPreviewQuerySchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: ATTACHMENT_PREVIEW_CONTENT_TYPES,
    responseHeaders: {
      [PAGE_COUNT_HEADER]: {
        description:
          "The number of pages of the whole stored PDF (not of the pages sent).",
        type: "integer",
      },
    },
    errors: ["not_found"],
  }),

  attachmentsThumb: defineEndpoint({
    id: "attachmentsThumb",
    method: "GET",
    path: "/api/v1/attachments/{id}/thumb",
    summary: "Thumbnail of an image attachment",
    description:
      "480 px WebP; 404 for attachments without a thumbnail (PDFs). Same headers as the content endpoint.",
    tags: ["attachments"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: ["image/webp"],
    errors: ["not_found"],
  }),
  notificationSettingsGet: defineEndpoint({
    id: "notificationSettingsGet",
    method: "GET",
    path: "/api/v1/me/notification-settings",
    summary: "The caller's push preferences and notification targets",
    description:
      "Own settings only. `pushStages` are the kinds of notification that reach the phone (the in-app list always has all of them); notifications arriving between `quietStart` and `quietEnd` (household time zone) are held back and sent afterwards. A target is a notify service of the connected smart-home system.",
    tags: ["notifications"],
    auth: "both",
    scopes: ["read"],
    response: notificationSettingsResponseSchema,
  }),

  notificationSettingsPut: defineEndpoint({
    id: "notificationSettingsPut",
    method: "PUT",
    path: "/api/v1/me/notification-settings",
    summary: "Replace the caller's push preferences and targets",
    description:
      "Replaces preferences and the whole list of targets (at most 10). Target names are lowercase letters, digits and underscores. `knownStages` names the stages the client can show: any other one stays as it is saved, so that a client older than the server does not switch it off. Without it, those of the apps up to 1.3.0 count as known (all but `defect`).",
    tags: ["notifications"],
    auth: "both",
    scopes: ["write"],
    body: notificationSettingsSchema,
    response: notificationSettingsResponseSchema,
  }),

  pushDevicesList: defineEndpoint({
    id: "pushDevicesList",
    method: "GET",
    path: "/api/v1/me/push-devices",
    summary:
      "The caller's browsers that receive web push, and the key to subscribe with",
    description:
      "Browsers, installed web apps and iPhone apps the caller switched push on for; other people's are not visible. `publicKey` is the `applicationServerKey` for `PushManager.subscribe()`. What is pushed and when follows the notification settings.",
    tags: ["notifications"],
    auth: "session",
    scopes: [],
    response: pushDevicesResponseSchema,
  }),

  pushDevicesCreate: defineEndpoint({
    id: "pushDevicesCreate",
    method: "POST",
    path: "/api/v1/me/push-devices",
    summary: "Switch web push on for the calling browser",
    description:
      "Takes the subscription of the browser (`PushSubscription.toJSON()` without `expirationTime`). The same address registered before, by anybody, is replaced. The device is removed when this session is signed out or ended by a password change, not when it merely runs out. At most 20 per person; the one renewed longest ago makes room.",
    tags: ["notifications"],
    auth: "session",
    scopes: [],
    body: pushDeviceRequestSchema,
    response: pushDeviceSchema,
    status: 201,
  }),

  pushDevicesRenew: defineEndpoint({
    id: "pushDevicesRenew",
    method: "PUT",
    path: "/api/v1/me/push-devices/{id}",
    summary: "Update the calling browser's subscription",
    description:
      "For the web app, which sends its current subscription now and then: browsers change the address, and a new login has a new session. 404 when the device was removed or signed out meanwhile (it is not switched on again).",
    tags: ["notifications"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    body: pushDeviceRequestSchema,
    response: pushDeviceSchema,
    errors: ["not_found"],
  }),

  pushDevicesDelete: defineEndpoint({
    id: "pushDevicesDelete",
    method: "DELETE",
    path: "/api/v1/me/push-devices/{id}",
    summary: "Switch web push off for one of the caller's devices",
    description: "Other people's devices are not visible: 404.",
    tags: ["notifications"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  pushDevicesTest: defineEndpoint({
    id: "pushDevicesTest",
    method: "POST",
    path: "/api/v1/me/push-devices/{id}/test",
    summary: "Send a test message to one of the caller's devices",
    description:
      "Sent at once, whatever the notification settings say. `sent` means the push service took it; `gone` that the device takes no more messages: a browser was removed, an iPhone (kind `app`) stays in the list until its app sends a new address.",
    tags: ["notifications"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: pushTestResponseSchema,
    errors: ["not_found"],
    idempotencyKey: false,
  }),

  appPushGet: defineEndpoint({
    id: "appPushGet",
    method: "GET",
    path: "/api/v1/me/app-push",
    summary: "Whether the calling app receives push",
    description:
      "For the iPhone app, which calls with its device token. `available` is false on a server without a key for Apple's push service.",
    tags: ["notifications"],
    auth: "bearer",
    scopes: ["read"],
    response: appPushSchema,
  }),

  appPushCreate: defineEndpoint({
    id: "appPushCreate",
    method: "POST",
    path: "/api/v1/me/app-push",
    summary: "Switch push on for the calling app",
    description:
      "Takes the address Apple gave the app. The same address registered before, by anybody, is replaced. Push ends with the device token of the app: signing out, revoking it or its end. What is pushed and when follows the notification settings. Apple can read the text of the notifications.",
    tags: ["notifications"],
    auth: "bearer",
    scopes: ["write"],
    body: appPushRequestSchema,
    response: appPushSchema,
    status: 201,
  }),

  appPushRenew: defineEndpoint({
    id: "appPushRenew",
    method: "PUT",
    path: "/api/v1/me/app-push",
    summary: "Update what the calling app said about its phone",
    description:
      "For every start of an app that has push on: Apple changes the address now and then. 404 when the phone was removed from the person's devices meanwhile (it is not switched on again).",
    tags: ["notifications"],
    auth: "bearer",
    scopes: ["write"],
    body: appPushRequestSchema,
    response: appPushSchema,
    errors: ["not_found"],
  }),

  appPushDelete: defineEndpoint({
    id: "appPushDelete",
    method: "DELETE",
    path: "/api/v1/me/app-push",
    summary: "Switch push off for the calling app",
    description: "Also answers 204 when it was off already.",
    tags: ["notifications"],
    auth: "bearer",
    scopes: ["write"],
    response: emptySchema,
    status: 204,
  }),

  appPushTest: defineEndpoint({
    id: "appPushTest",
    method: "POST",
    path: "/api/v1/me/app-push/test",
    summary: "Send a test message to the calling app",
    description:
      "Sent at once, whatever the notification settings say. `sent` means Apple took it, `gone` that the phone's address has ended (the app sends its new one at the next start). `error` is Apple's reason, or `no_key` on a server without a key.",
    tags: ["notifications"],
    auth: "bearer",
    scopes: ["write"],
    response: pushTestResponseSchema,
    errors: ["not_found"],
    idempotencyKey: false,
  }),

  integrationsList: defineEndpoint({
    id: "integrationsList",
    method: "GET",
    path: "/api/v1/integrations",
    summary: "The integrations and their connection status",
    description:
      "One entry per kind: the household's connection, or the caller's own for kinds each person connects. Never contains the access token; the address and settings of a household connection are shown to administrators only.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    response: listIntegrationsResponseSchema,
  }),

  integrationsSave: defineEndpoint({
    id: "integrationsSave",
    method: "PUT",
    path: "/api/v1/integrations/{kind}",
    summary: "Create or change a connection",
    description:
      "Household-level kinds need an administrator. A new connection needs the token, and so does a changed address (a stored token is never sent to another host); a blank token keeps the stored one. The status resets to `unknown` until the next check.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["write"],
    params: integrationKindParamsSchema,
    body: saveIntegrationRequestSchema,
    response: integrationSchema,
    errors: ["forbidden"],
  }),

  integrationsDelete: defineEndpoint({
    id: "integrationsDelete",
    method: "DELETE",
    path: "/api/v1/integrations/{kind}",
    summary: "Remove a connection",
    description:
      "Household-level kinds need an administrator. Tasks, assets and hints that refer to the system keep working without live data.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["write"],
    params: integrationKindParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["forbidden", "not_found"],
  }),

  integrationsTest: defineEndpoint({
    id: "integrationsTest",
    method: "POST",
    path: "/api/v1/integrations/{kind}/test",
    summary: "Check the connection now",
    description:
      "Calls the system once and records the outcome as the connection's status. An unreachable system is a normal answer (`ok: false` with an error code and message), not an HTTP error. Household-level kinds need an administrator.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["write"],
    params: integrationKindParamsSchema,
    response: testIntegrationResponseSchema,
    errors: ["forbidden", "not_found"],
    idempotencyKey: false,
  }),

  integrationsEntities: defineEndpoint({
    id: "integrationsEntities",
    method: "GET",
    path: "/api/v1/integrations/{kind}/entities",
    summary: "Entities of the connected system (entity picker)",
    description:
      "From a short-lived cache of the system's states. Filter by `q` (id or name) and `domain`. 404 when the kind has no connection or no such operation; 502 `upstream_error` when the system does not answer.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    query: listEntitiesQuerySchema,
    response: listEntitiesResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsNotifyServices: defineEndpoint({
    id: "integrationsNotifyServices",
    method: "GET",
    path: "/api/v1/integrations/{kind}/notify-services",
    summary: "Notify services of the connected system",
    description: "Candidates for a person's notification targets.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    response: listNotifyServicesResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsCalendars: defineEndpoint({
    id: "integrationsCalendars",
    method: "GET",
    path: "/api/v1/integrations/{kind}/calendars",
    summary: "Calendars of the connected system",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    response: listCalendarsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsDevices: defineEndpoint({
    id: "integrationsDevices",
    method: "GET",
    path: "/api/v1/integrations/{kind}/devices",
    summary: "Devices of the connected system that no asset represents yet",
    description:
      "Suggestions for the inventory: manufacturer, model, name and area of every enabled device that matches no asset (by external reference, name, or manufacturer and model). Creating an asset from one is a separate call with `externalSource` and `externalRef`.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    response: listDevicesResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsAreas: defineEndpoint({
    id: "integrationsAreas",
    method: "GET",
    path: "/api/v1/integrations/{kind}/areas",
    summary: "Areas of the connected system (area picker)",
    description:
      "Every area with its name, the name of its floor when the system has floors, and the id of the room that already stores it in `haAreaId` (null when none does). Candidates for `POST /rooms/import-areas`. 404 without a connection or for a kind without areas; 502 `upstream_error` when the system does not answer.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    response: listAreasResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsTags: defineEndpoint({
    id: "integrationsTags",
    method: "GET",
    path: "/api/v1/integrations/{kind}/tags",
    summary: "Tags of the connected document system",
    description:
      "From the caller's own connection (each person connects their own account). 404 without a connection or for a kind without tags; 502 `upstream_error` when the system does not answer.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    query: listPickerQuerySchema,
    response: listTagsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsCorrespondents: defineEndpoint({
    id: "integrationsCorrespondents",
    method: "GET",
    path: "/api/v1/integrations/{kind}/correspondents",
    summary: "Correspondents of the connected document system",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    query: listPickerQuerySchema,
    response: listCorrespondentsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsCustomFields: defineEndpoint({
    id: "integrationsCustomFields",
    method: "GET",
    path: "/api/v1/integrations/{kind}/custom-fields",
    summary: "Custom fields of the connected document system",
    description: "Candidates for the warranty fields: pick date fields.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    query: listPickerQuerySchema,
    response: listCustomFieldsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsGroups: defineEndpoint({
    id: "integrationsGroups",
    method: "GET",
    path: "/api/v1/integrations/{kind}/groups",
    summary: "Groups of the connected document system",
    description:
      "Candidates for the groups that get access to pushed documents. The account needs the permission to view groups, otherwise 502 `upstream_error` with `details.code` `forbidden`.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    query: listPickerQuerySchema,
    response: listGroupsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsStoragePaths: defineEndpoint({
    id: "integrationsStoragePaths",
    method: "GET",
    path: "/api/v1/integrations/{kind}/storage-paths",
    summary: "Storage paths of the connected document system",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    query: listPickerQuerySchema,
    response: listStoragePathsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  documentsList: defineEndpoint({
    id: "documentsList",
    method: "GET",
    path: "/api/v1/documents",
    summary: "Documents of the caller's document system",
    description:
      "Read through the caller's own connection, so everybody sees what their own account may see. With `q` the title and text are searched live in the provider (at most 100 hits); without it the synced household documents are listed (tag, correspondent and linked filters apply to both). Every item says where hauswart uses it (`linkedTo`). 404 without a connection; 502 `upstream_error` when the system does not answer.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    query: listDocumentsQuerySchema,
    response: listDocumentsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  documentsSuggestions: defineEndpoint({
    id: "documentsSuggestions",
    method: "GET",
    path: "/api/v1/documents/suggestions",
    summary: "Inventory and contact suggestions from the document system",
    description:
      "`kind=asset`: receipts (documents with a receipt tag) with a warranty date that no asset is linked to yet; accepting creates the asset and links the document with role `receipt` (the link fills the warranty dates). `kind=contact`: correspondents of the synced documents that no contact stands for yet; pass `externalSource` and `externalRef` of the item when creating the contact. Built from the caller's own synced documents only.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    query: documentSuggestionsQuerySchema,
    response: documentSuggestionsResponseSchema,
    errors: ["not_found"],
  }),

  documentUploadsGet: defineEndpoint({
    id: "documentUploadsGet",
    method: "GET",
    path: "/api/v1/documents/uploads/{jobId}",
    summary: "State of a push to the document system",
    description:
      "Only the person who started the job sees it (404 for everybody else). Poll until `status` is `done` or `failed`.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    params: documentUploadParamsSchema,
    response: documentUploadSchema,
    errors: ["not_found"],
  }),

  documentsGet: defineEndpoint({
    id: "documentsGet",
    method: "GET",
    path: "/api/v1/documents/{provider}/{externalId}",
    summary: "One document: metadata and where it is used",
    description:
      "Asked live through the caller's own connection (never another person's): 404 when the caller has no connection or the system does not show them the document.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    params: documentParamsSchema,
    response: documentDetailSchema,
    errors: ["not_found", "upstream_error"],
  }),

  documentsPreview: defineEndpoint({
    id: "documentsPreview",
    method: "GET",
    path: "/api/v1/documents/{provider}/{externalId}/preview",
    summary: "Preview of a document (PDF or image)",
    description:
      "Streamed through the caller's own connection, at most 25 MB; only PDF, raster images and plain text are sent inline, anything else as `application/octet-stream` download. `nosniff`, a restrictive CSP, `Cache-Control: private`. 404 without a connection or when the account may not see the document.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    params: documentParamsSchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: DOCUMENT_CONTENT_TYPES,
    errors: ["not_found", "upstream_error"],
  }),

  documentsThumb: defineEndpoint({
    id: "documentsThumb",
    method: "GET",
    path: "/api/v1/documents/{provider}/{externalId}/thumb",
    summary: "Thumbnail of a document",
    description: "Same rules as the preview; WebP.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    params: documentParamsSchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: DOCUMENT_CONTENT_TYPES,
    errors: ["not_found", "upstream_error"],
  }),

  documentsDownload: defineEndpoint({
    id: "documentsDownload",
    method: "GET",
    path: "/api/v1/documents/{provider}/{externalId}/download",
    summary: "Download of a document",
    description:
      "The archived PDF, or with `?original=1` the original file; sent as an attachment. Same rules as the preview.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    params: documentParamsSchema,
    query: downloadQuerySchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: DOCUMENT_CONTENT_TYPES,
    errors: ["not_found", "upstream_error"],
  }),

  documentLinksList: defineEndpoint({
    id: "documentLinksList",
    method: "GET",
    path: "/api/v1/document-links",
    summary: "Links between documents and things in hauswart",
    description:
      "Filter by owner (`ownerType` + `ownerId`) or by document (`provider` + `externalId`). Each link says whether the caller's own account can read the document (`available`); a document that is not shared with the caller shows no title.",
    tags: ["documents"],
    auth: "both",
    scopes: ["read"],
    query: listDocumentLinksQuerySchema,
    response: listDocumentLinksResponseSchema,
  }),

  documentLinksCreate: defineEndpoint({
    id: "documentLinksCreate",
    method: "POST",
    path: "/api/v1/document-links",
    summary: "Link a document to an asset, room, task, ...",
    description:
      "The caller's own account must be able to read the document (404 otherwise). The same document can be linked to the same owner once per role (409 `conflict`). A receipt or warranty document on an asset fills its warranty dates when they are empty or came from a document. A page owner needs `docs:write`. With the connection setting `writeBackNotes` a note with the hauswart link is added to the document (once).",
    tags: ["documents"],
    auth: "both",
    scopes: ["write"],
    body: createDocumentLinkRequestSchema,
    response: documentLinkSchema,
    status: 201,
    errors: ["not_found", "conflict", "upstream_error"],
  }),

  documentLinksDelete: defineEndpoint({
    id: "documentLinksDelete",
    method: "DELETE",
    path: "/api/v1/document-links/{id}",
    summary: "Remove a link",
    description:
      "Only the link: the document stays in its system and an asset keeps the warranty dates it got. A page owner needs `docs:write`.",
    tags: ["documents"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  attachmentsPushToDocuments: defineEndpoint({
    id: "attachmentsPushToDocuments",
    method: "POST",
    path: "/api/v1/attachments/{id}/push-to-documents",
    summary: "Send an attachment to the caller's document system",
    description:
      "Starts a job (202) that uploads the file with the connection's upload tags, storage path and correspondent, waits until the system has consumed it, gives the connection's groups access, links the new document to the attachment's owner and, when enabled, leaves a note with the hauswart link. Poll `GET /documents/uploads/{jobId}`. Owners that cannot be linked (a hint) are refused with 400; 404 without a connection.",
    tags: ["documents"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: pushToDocumentsRequestSchema,
    response: documentUploadSchema,
    status: 202,
    errors: ["not_found"],
  }),

  integrationsCategories: defineEndpoint({
    id: "integrationsCategories",
    method: "GET",
    path: "/api/v1/integrations/{kind}/categories",
    summary: "Categories of the connected finance app (category map picker)",
    description:
      "Your own connection only. 404 when you have no connection of this kind or it has no such operation; 502 `upstream_error` when the system does not answer.",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    response: listFinanceCategoriesResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  integrationsAccounts: defineEndpoint({
    id: "integrationsAccounts",
    method: "GET",
    path: "/api/v1/integrations/{kind}/accounts",
    summary: "Accounts of the connected finance app",
    tags: ["integrations"],
    auth: "both",
    scopes: ["read"],
    params: integrationKindParamsSchema,
    response: listFinanceAccountsResponseSchema,
    errors: ["not_found", "upstream_error"],
  }),

  haAction: defineEndpoint({
    id: "haAction",
    method: "POST",
    path: "/api/v1/ha/action",
    summary: "A button on a pushed notification was tapped",
    description:
      'Called by the smart-home system when someone taps "done" on a notification: `{"action": "HW_DONE_<token>"}` with an API token of kind `ha` and the `ha:action` scope. The token resolves to the task occurrence the notification was about and to the person it was sent to; the completion is attributed to that person (source `notification`), not to the calling token. 404 for an unknown action, 410 `gone` when the token expired, its task is gone, the occurrence was settled otherwise, or the first completion was undone. Tapping again (or a retried request) answers 200 with the first completion and `replayed: true`.',
    tags: ["notifications"],
    auth: "bearer",
    scopes: ["ha:action"],
    body: actionRequestSchema,
    response: actionResponseSchema,
    errors: ["forbidden", "not_found", "gone"],
  }),

  calendarFeedsList: defineEndpoint({
    id: "calendarFeedsList",
    method: "GET",
    path: "/api/v1/calendar-feeds",
    summary: "List the calling user's calendar feeds",
    description:
      "Each feed has a secret subscription address (`url`, `https://…/api/public/cal/<token>.ics`) for any calendar app; only its owner sees it. Other users' feeds are not visible.",
    tags: ["calendar"],
    auth: "session",
    scopes: [],
    response: listCalendarFeedsResponseSchema,
  }),

  calendarFeedsCreate: defineEndpoint({
    id: "calendarFeedsCreate",
    method: "POST",
    path: "/api/v1/calendar-feeds",
    summary: "Create a calendar feed",
    description:
      "`scope` `mine` = tasks assigned to the caller or to nobody, `all` = every active task. Estimated dates are only included with `includeEstimated`. `alarmTime` (`HH:MM`, household time zone) adds an alarm `alarmDaysBefore` days ahead of each event (1 = the evening before). At most 10 feeds per user.",
    tags: ["calendar"],
    auth: "session",
    scopes: [],
    body: createCalendarFeedRequestSchema,
    response: calendarFeedSchema,
    status: 201,
    errors: ["conflict"],
    idempotencyKey: false,
  }),

  calendarFeedsUpdate: defineEndpoint({
    id: "calendarFeedsUpdate",
    method: "PATCH",
    path: "/api/v1/calendar-feeds/{id}",
    summary: "Change a calendar feed",
    tags: ["calendar"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    body: updateCalendarFeedRequestSchema,
    response: calendarFeedSchema,
    errors: ["not_found"],
  }),

  calendarFeedsDelete: defineEndpoint({
    id: "calendarFeedsDelete",
    method: "DELETE",
    path: "/api/v1/calendar-feeds/{id}",
    summary: "Delete a calendar feed",
    description: "The subscription address stops working at once (404).",
    tags: ["calendar"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  calendarFeedsRotate: defineEndpoint({
    id: "calendarFeedsRotate",
    method: "POST",
    path: "/api/v1/calendar-feeds/{id}/rotate",
    summary: "Give a calendar feed a new address",
    description:
      "The old address stops working at once; subscribers must use the new `url`.",
    tags: ["calendar"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: calendarFeedSchema,
    errors: ["not_found"],
    idempotencyKey: false,
  }),

  calendarTargetsList: defineEndpoint({
    id: "calendarTargetsList",
    method: "GET",
    path: "/api/v1/calendar-targets",
    summary: "The calendars hauswart pushes items into",
    description:
      "The household's targets and the caller's own (another person's are not visible). A target pushes appointments, due dates, preparations and deadlines into one calendar of a connected system (`direction` is `push`: the calendar is never read back, edits there are not noticed until the item changes in hauswart). Every target has the calendar it writes into (`remoteCalendarId`, and `remoteName`, its name in the connected system, which follows a rename there), its health (`status`, `lastError`, `consecutiveFailures`, `lastCheckedAt`, and `nextAttemptAt`: not before when it is tried again, by the back-off after failures), what the last run did (`lastStats`), what the calendar allows (`capabilities`) and whether the caller may change it (`canManage`).",
    tags: ["calendar"],
    auth: "both",
    scopes: ["read"],
    response: listCalendarTargetsResponseSchema,
  }),

  calendarTargetsCreate: defineEndpoint({
    id: "calendarTargetsCreate",
    method: "POST",
    path: "/api/v1/calendar-targets",
    summary: "Add a calendar to push items into",
    description:
      "`provider` is the connected system, `remoteCalendarId` a calendar from `GET /integrations/{provider}/calendars` (one that allows creating events). Calendars of the household's connection are administrators' business and always carry everything (`scope` `all`); a person's own connection gives targets of that person. `config.kinds` says what goes in (`appointments`, `task_due`, `preparations`, `defect_deadlines`, `insurance_deadlines`, `warranty_ends`); items that only have a date become all-day events or, with `timedMode` `timed`, events of `dueDurationMinutes` from `dueTime`. The first sync follows at once. 404 without a working connection or adapter, 400 on `remoteCalendarId` for a calendar that does not exist (`details.code` `calendar_not_found`) or cannot take events (`calendar_unsupported`), 409 for a calendar that already has a target, 502 `upstream_error` when the system does not answer.",
    tags: ["calendar"],
    auth: "both",
    scopes: ["write"],
    body: createCalendarTargetRequestSchema,
    response: calendarTargetSchema,
    status: 201,
    errors: ["forbidden", "not_found", "conflict", "upstream_error"],
  }),

  calendarTargetsUpdate: defineEndpoint({
    id: "calendarTargetsUpdate",
    method: "PATCH",
    path: "/api/v1/calendar-targets/{id}",
    summary: "Change a calendar target",
    description:
      "`config` is merged over the stored settings (send the fields that change). The next sync applies it: events of kinds that are no longer carried are removed from the calendar when it allows deleting. Household targets need an administrator; another person's target is a 404.",
    tags: ["calendar"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    body: updateCalendarTargetRequestSchema,
    response: calendarTargetSchema,
    errors: ["forbidden", "not_found"],
  }),

  calendarTargetsDelete: defineEndpoint({
    id: "calendarTargetsDelete",
    method: "DELETE",
    path: "/api/v1/calendar-targets/{id}",
    summary: "Remove a calendar target",
    description:
      "The events hauswart wrote stay in the calendar, and a new target for the same calendar takes them over, unless `removeRemote=true`: then the events carrying hauswart's marker are deleted first, while no sync of the target can run (409 `conflict` with `details.code` `busy` when one is running right now: try again in a moment; 400 on `removeRemote` for a calendar that cannot delete events; 409 when the connection is switched off; 502 `upstream_error` when the system fails). A failure before an event was touched leaves the target as it was; one that stops after the removal began (`details.deleted`, `details.remaining`, `details.disabled` true) leaves the target in place but switched off, so that the next sync does not write the events again, and a second try continues. Household targets need an administrator.",
    tags: ["calendar"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    query: deleteCalendarTargetQuerySchema,
    response: emptySchema,
    status: 204,
    errors: ["forbidden", "not_found", "conflict", "upstream_error"],
  }),

  calendarTargetsSync: defineEndpoint({
    id: "calendarTargetsSync",
    method: "POST",
    path: "/api/v1/calendar-targets/{id}/sync",
    summary: "Sync a calendar target now",
    description:
      "Runs the sync of the target at once, whatever the back-off says, and answers with what it did (`counts`) and the fresh target. A run is limited in size: `counts.remaining` is the work left for the next run. A failed run is a normal answer (`ok: false` with an error `code`, also on the target as `lastError`): `unauthorized`, `forbidden`, `timeout`, `network`, `tls`, `server`, `blocked_host` and other codes of the connection, `calendar_missing`, `unsupported` (the calendar cannot take events), `unconfirmed` (the calendar did not show events just written), `config_invalid`, `busy` (a run is going on), `disabled` and `no_connection`. Household targets need an administrator.",
    tags: ["calendar"],
    auth: "both",
    scopes: ["write"],
    params: idParamsSchema,
    response: calendarSyncResponseSchema,
    errors: ["forbidden", "not_found"],
    idempotencyKey: false,
  }),

  emergencyGet: defineEndpoint({
    id: "emergencyGet",
    method: "GET",
    path: "/api/v1/emergency",
    summary: "Everything for the emergency page",
    description:
      "Pages of the sections `emergency` and `rules` (member HTML, secret blocks included), contacts marked as emergency contacts and devices marked `showOnEmergency` with their pinned hints.",
    tags: ["emergency"],
    auth: "both",
    scopes: ["read"],
    response: emergencySchema,
  }),

  emergencyExport: defineEndpoint({
    id: "emergencyExport",
    method: "GET",
    path: "/api/v1/emergency/export.pdf",
    summary: "Printable emergency and cover sheet as a PDF",
    description:
      "An A4 document with the emergency contacts, the important places and devices (with pinned hints) and the text of the emergency and rules pages. Secret blocks are left out unless `includeSecrets=1`; the sheet then carries a prominent confidentiality notice. Language follows the caller's account.",
    tags: ["emergency"],
    auth: "both",
    scopes: ["read"],
    query: exportEmergencyQuerySchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: ["application/pdf"],
  }),

  guestLinksList: defineEndpoint({
    id: "guestLinksList",
    method: "GET",
    path: "/api/v1/guest-links",
    summary: "List the household's guest links",
    description:
      "All members see and manage all guest links. The address is shown on creation only; a lost one is replaced with a rotation.",
    tags: ["guest-links"],
    auth: "session",
    scopes: [],
    response: listGuestLinksResponseSchema,
  }),

  guestLinksCreate: defineEndpoint({
    id: "guestLinksCreate",
    method: "POST",
    path: "/api/v1/guest-links",
    summary: "Create a guest link",
    description:
      "`expiresAt` is required and at most 90 days away. `pin` (4 to 8 digits) adds a PIN gate. A guest sees only content flagged guest-visible that the link's `sections` (and `pageIds`) cover; secret blocks only with `includeSecrets`. The response carries the address (`url`, `/g/<token>`) once.",
    tags: ["guest-links"],
    auth: "session",
    scopes: [],
    body: createGuestLinkRequestSchema,
    response: createdGuestLinkSchema,
    status: 201,
    idempotencyKey: false,
  }),

  guestLinksUpdate: defineEndpoint({
    id: "guestLinksUpdate",
    method: "PATCH",
    path: "/api/v1/guest-links/{id}",
    summary: "Change a guest link",
    description:
      "`pin` sets a new PIN (which also reopens a link closed by wrong guesses) or removes it with null. A revoked link cannot be changed (409).",
    tags: ["guest-links"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    body: updateGuestLinkRequestSchema,
    response: guestLinkSchema,
    errors: ["not_found", "conflict"],
  }),

  guestLinksRevoke: defineEndpoint({
    id: "guestLinksRevoke",
    method: "DELETE",
    path: "/api/v1/guest-links/{id}",
    summary: "Revoke a guest link",
    description:
      "The address stops working at once; the link stays in the list as revoked.",
    tags: ["guest-links"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found"],
  }),

  guestLinksRotate: defineEndpoint({
    id: "guestLinksRotate",
    method: "POST",
    path: "/api/v1/guest-links/{id}/rotate",
    summary: "Give a guest link a new address",
    description:
      "The old address stops working at once. The response carries the new address (`url`) once.",
    tags: ["guest-links"],
    auth: "session",
    scopes: [],
    params: idParamsSchema,
    response: createdGuestLinkSchema,
    errors: ["not_found", "conflict"],
    idempotencyKey: false,
  }),

  aiTasksCreate: defineEndpoint({
    id: "aiTasksCreate",
    method: "POST",
    path: "/api/v1/ai-tasks",
    summary: "Put a receipt in the queue for an assistant to book",
    description:
      "multipart/form-data with `file` (an image or a PDF, like an attachment: JPEG, PNG and WebP images are re-encoded and lose their metadata, PDFs are stored as uploaded, at most 25 MiB; the same `invalid_request` errors with `details.code` as `POST /attachments`), optional `kind` (`receipt`, the default, or `fuel_receipt` for the receipt of a fill-up), `note` (the uploader's own words, at most 1000 characters) and the hints `bookId` (an open cost book, else a 400 on `bookId`) and `assetId`. A `fuel_receipt` needs `assetId` (a vehicle, else a 400 on `assetId`) and `odometer`, which a fuel receipt does not print, and takes `fullTank` (`true` or `false`, default true) and `fuelDate` (default today, never in the future). The reading is checked at upload against the vehicle's readings of that date like a fill's (400 on `odometer` with `details.code` `lower_than_previous` or `higher_than_next` and the neighbouring reading), and nothing is recorded until the fill is logged. For a `receipt` those three fields are a 400 on the field. The task starts `pending` and is shared by the whole household; the caller is its uploader, who is the default payer of what is booked from it. An assistant (the MCP tools `list_ai_tasks`, `get_ai_task`, `complete_ai_task`, `dismiss_ai_task`) reads the receipt, books the entries and completes the task. Needs `costs:write` because the outcome is cost entries. A repeated `idempotencyKey` (8 to 128 characters; unique per person who uploads, whatever credential they use; answered before the odometer is checked, so a retry after the fill was booked is not a 400) returns the first task with status 200 and stores and queues nothing; the same key for a different receipt (another file, or another kind, book or device, for a fuel receipt also another `odometer`, `fullTank` or `fuelDate`; the note does not count) is a 409 `conflict` with `details.code` `idempotency_key_reused`; once the task is deleted its key is free again. Send one per receipt and keep it for a retry that got no answer.",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["costs:write"],
    body: createAiTaskRequestSchema,
    bodyType: "multipart",
    maxBodyBytes: MAX_UPLOAD_REQUEST_BYTES,
    response: aiTaskSchema,
    status: 201,
    errors: ["conflict"],
  }),

  aiTasksList: defineEndpoint({
    id: "aiTasksList",
    method: "GET",
    path: "/api/v1/ai-tasks",
    summary: "List the tasks of the receipt queue",
    description:
      "Every member sees every task (the queue is household data, like cost entries). Newest first; filter by `status` (`pending|done|dismissed`) and `kind`. Without a filter all statuses are listed.",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["read"],
    query: listAiTasksQuerySchema,
    response: listAiTasksResponseSchema,
  }),

  aiTasksCount: defineEndpoint({
    id: "aiTasksCount",
    method: "GET",
    path: "/api/v1/ai-tasks/count",
    summary: "Count the tasks of the receipt queue",
    description:
      "`{count}` with the filters of the list (`status`, `kind`) and without reading the tasks, for a badge: `?status=pending` is how many receipts wait to be booked. Every member sees the same number (the queue is household data). The dashboard carries the pending count as `pendingReceiptCount`.",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["read"],
    query: countAiTasksQuerySchema,
    response: aiTaskCountSchema,
  }),

  aiTasksGet: defineEndpoint({
    id: "aiTasksGet",
    method: "GET",
    path: "/api/v1/ai-tasks/{id}",
    summary: "Get a task of the receipt queue",
    description:
      "With the file (`attachment`, whose `url` and `thumbUrl` serve it), the uploader's note and hints, `claim` (who opened the pending task within the last 15 minutes, if anybody), `bookedSoFar` (the cost entries that exist and were booked for the task with `receiptTaskId`, oldest first: what an interrupted client or somebody else's client already did), for a `fuel_receipt` `fuel` (`odometer`, `odometerUnit`, `fullTank` and `date` as the uploader gave them; null for other kinds) and, once processed, the result: the ids the processor reported and the cost entries that still exist (`result.costs`).",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: aiTaskSchema,
    errors: ["not_found"],
  }),

  aiTasksPreview: defineEndpoint({
    id: "aiTasksPreview",
    method: "GET",
    path: "/api/v1/ai-tasks/{id}/preview",
    summary: "The task's file sized for an assistant to read",
    description:
      "The receipt as an image of at most 1600 px on the longest side and about 1.5 MB: an image that is smaller is sent as stored, a larger one is scaled down and sent as JPEG (a very long, narrow receipt may keep up to 3200 px on its long side so that its text stays legible). A PDF is sent as stored. 404 when the task has no file any more. Sent with `nosniff`, an `ETag` and `Cache-Control: private, no-cache` (a copy is kept but asked about every time, since the scaled copy can change while the file does not: `If-None-Match` answers 304); use `GET /attachments/{id}/content` (the task's `attachment.url`) for the original.",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["read"],
    params: idParamsSchema,
    response: binaryResponseSchema,
    responseType: "binary",
    contentTypes: AI_TASK_PREVIEW_CONTENT_TYPES,
    errors: ["not_found"],
  }),

  aiTasksClaim: defineEndpoint({
    id: "aiTasksClaim",
    method: "POST",
    path: "/api/v1/ai-tasks/{id}/claim",
    summary: "Mark a task as being worked on",
    description:
      "A soft lease for clients that work through the queue: it records the caller as the one who opened the pending task, for 15 minutes (renewed by calling this again, and by booking for the task with `receiptTaskId`), and answers the task with its `claim`. If somebody else holds an unexpired lease it stays theirs and the answer says so, so a client can warn before it books a receipt another client may be booking right now. Nothing is locked: booking and completing work for everybody, and the rules of the queue (a closed task takes no more bookings, a second completion with other entries is a 409) are what keep a receipt from being booked twice. A task that is done or dismissed is answered as it is, with no claim. No request body; needs `costs:write` like the other writes of the queue.",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: aiTaskSchema,
    errors: ["not_found"],
  }),

  aiTasksComplete: defineEndpoint({
    id: "aiTasksComplete",
    method: "POST",
    path: "/api/v1/ai-tasks/{id}/complete",
    summary: "Close a task as done with the entries it produced",
    description:
      "`createdCostIds` and `createdFuelLogIds` name entries that must exist (400 on the field otherwise) and must be the task's result: booked for this task (`receiptTaskId`) or created after the task was queued. An entry that existed before the task, a fuel log entry made before it and an entry booked for another task are a 400 on the field, naming the ids (a payment booked twice is not what the receipt became; dismiss the task if it was booked already). At least one entry is needed (a receipt that produced nothing is dismissed instead). In one transaction every cost entry named, and the cost entry each named fuel log entry booked, is flagged `reviewNeeded` (it was booked from a receipt somebody else read; entries booked for the task were flagged then, and a review a person did since is never undone), the file moves to the first of those cost entries as its receipt (the others get a copy; a free fuel fill has no cost entry) and the task becomes `done` with the result, `completedAt`, `completedVia` (`session` or the token kind) and who closed it (`completedByUserId`, `completedByName`: the person in the browser, or the owner of the token). `note` is for the people reading the entries (what was unsure). The uploader gets a `receipt` notification naming the first entry and how many more there are, with a link to the cost entry (or to the queue when there are several, or a free fill without an entry), unless they completed it themselves in the web app or the mobile app. Idempotent: completing a done task with the same entries (in any order) answers 200 with the task as it is (the first closer stays); with other entries it is a 409 `conflict`, and so is completing a dismissed task. Send a JSON body.",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: completeAiTaskRequestSchema,
    response: aiTaskSchema,
    errors: ["not_found", "conflict"],
  }),

  aiTasksDismiss: defineEndpoint({
    id: "aiTasksDismiss",
    method: "POST",
    path: "/api/v1/ai-tasks/{id}/dismiss",
    summary: "Close a task without booking anything",
    description:
      "For a file that is no receipt, unreadable or already booked; `reason` (at most 500 characters) tells the uploader why. The file stays with the task until the task is deleted. Who dismissed it is recorded like for a completion (`completedByUserId`, `completedByName`), and the uploader is notified as after a completion (with the reason, if one was given). Idempotent: dismissing a dismissed task answers 200 with the task as it is (the first reason and the first closer stay); a done task is a 409 `conflict`. Send a JSON body (`{}` is enough).",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    body: dismissAiTaskRequestSchema,
    response: aiTaskSchema,
    errors: ["not_found", "conflict"],
  }),

  aiTasksDelete: defineEndpoint({
    id: "aiTasksDelete",
    method: "DELETE",
    path: "/api/v1/ai-tasks/{id}",
    summary: "Delete a task",
    description:
      "Only the uploader or an administrator (403 `forbidden` otherwise). Removes the task and the file while it still belongs to the task (pending or dismissed); a file that moved to a cost entry stays there as that entry's receipt. The cost entries are not touched.",
    tags: ["ai-tasks"],
    auth: "both",
    scopes: ["costs:write"],
    params: idParamsSchema,
    response: emptySchema,
    status: 204,
    errors: ["not_found", "forbidden"],
  }),
};

export type Endpoints = typeof endpoints;
export const endpointList: readonly AnyEndpoint[] = Object.values(endpoints);
