import { z } from "zod";
import { APNS_ENVIRONMENTS } from "../enums";
import { isoTimestampSchema } from "./common";

const base64urlSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_-]+={0,2}$/, {
    error: "Expected base64url",
  });

export const PUSH_LABEL_MAX = 64;

/** What `PushManager.subscribe()` gives a browser, and what to call the device. */
export const pushDeviceRequestSchema = z.strictObject({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.strictObject({ p256dh: base64urlSchema, auth: base64urlSchema }),
  label: z.string().trim().min(1).max(PUSH_LABEL_MAX),
});
export type PushDeviceRequest = z.output<typeof pushDeviceRequestSchema>;

export const pushDeviceSchema = z
  .object({
    id: z.string(),
    /** `browser`: a browser or the installed web app; `app`: the iPhone app. */
    kind: z.enum(["browser", "app"]),
    label: z.string(),
    createdAt: isoTimestampSchema,
    /** When a message last reached its push service; null before the first. */
    lastSentAt: isoTimestampSchema.nullable(),
  })
  .meta({ id: "PushDevice" });
export type PushDevice = z.infer<typeof pushDeviceSchema>;

export const pushDevicesResponseSchema = z.object({
  /** This server's public key (base64url), the `applicationServerKey` a browser subscribes with. */
  publicKey: z.string(),
  items: z.array(pushDeviceSchema),
});

/** `gone`: the browser no longer takes messages and the device was removed. `error` is a short code. */
export const pushTestResponseSchema = z.object({
  status: z.enum(["sent", "failed", "gone"]),
  error: z.string().nullable(),
});

/** What the iPhone app knows about its phone. */
export const appPushRequestSchema = z.strictObject({
  /** The address Apple gave the app (hex). */
  deviceToken: z
    .string()
    .regex(/^(?:[0-9a-fA-F]{2}){32,100}$/, { error: "Expected hex" })
    .toLowerCase(),
  /** Which of Apple's push services it is for: `sandbox` for a build from Xcode, else `production`. */
  environment: z.enum(APNS_ENVIRONMENTS),
  /** The app reminds of due tasks itself: `due` and `overdue` are then not sent to it for tasks with a fixed date. */
  remindsItself: z.boolean(),
});
export type AppPushRequest = z.output<typeof appPushRequestSchema>;

export const appPushSchema = z
  .object({
    /** The server has a key for Apple's push service. Without one nothing arrives, whatever the app registers. */
    available: z.boolean(),
    /** This app receives push. */
    enabled: z.boolean(),
    remindsItself: z.boolean(),
    lastSentAt: isoTimestampSchema.nullable(),
  })
  .meta({ id: "AppPush" });
