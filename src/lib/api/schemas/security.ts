import { z } from "zod";
import { isoTimestampSchema } from "./common";
import { loginRequestSchema } from "./auth";

export const PASSKEY_NAME_MAX = 64;

export const passkeySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    /** Synced by its provider, so it is not lost with the device. */
    backedUp: z.boolean(),
    lastUsedAt: isoTimestampSchema.nullable(),
    createdAt: isoTimestampSchema,
  })
  .meta({ id: "Passkey" });
export type Passkey = z.infer<typeof passkeySchema>;

export const securitySchema = z.object({
  twoFactor: z.object({
    enabled: z.boolean(),
    enabledAt: isoTimestampSchema.nullable(),
    recoveryCodesLeft: z.number().int().min(0),
  }),
  passkeys: z.array(passkeySchema),
});
export type Security = z.infer<typeof securitySchema>;

/** The calling person's password, for a change to how they sign in. */
export const confirmPasswordRequestSchema = z.strictObject({
  currentPassword: loginRequestSchema.shape.password,
});

export const twoFactorSetupSchema = z.object({
  secret: z.string().describe("Base32, for typing it into the app."),
  uri: z.string().describe("The `otpauth://` address for the QR code."),
});

export const enableTwoFactorRequestSchema = z.strictObject({
  code: z.string().trim().min(1).max(16),
});

export const recoveryCodesSchema = z.object({
  recoveryCodes: z
    .array(z.string())
    .describe("Shown once; each works once instead of a code of the app."),
});

/** Passed on to the browser as it is, so only described here. */
const browserOptionsSchema = z.record(z.string(), z.unknown());

export const passkeyCreationOptionsSchema = z.object({
  options: browserOptionsSchema.describe(
    "WebAuthn `PublicKeyCredentialCreationOptionsJSON`, for `navigator.credentials.create`.",
  ),
});

export const passkeyRequestOptionsSchema = z.object({
  options: browserOptionsSchema.describe(
    "WebAuthn `PublicKeyCredentialRequestOptionsJSON`, for `navigator.credentials.get`.",
  ),
});

const base64urlSchema = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

/** What browsers add to these objects beyond the fields the server reads differs, so other keys are dropped, not refused. */
const credentialShape = {
  id: base64urlSchema(2048),
  rawId: base64urlSchema(2048),
  type: z.literal("public-key"),
};

const passkeyRegistrationSchema = z.object({
  ...credentialShape,
  response: z.object({
    clientDataJSON: base64urlSchema(8192),
    attestationObject: base64urlSchema(65_536),
    transports: z.array(z.string().max(32)).max(16).optional(),
  }),
});
export type PasskeyRegistration = z.infer<typeof passkeyRegistrationSchema>;

export const createPasskeyRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(PASSKEY_NAME_MAX),
  credential: passkeyRegistrationSchema.describe(
    "WebAuthn `RegistrationResponseJSON`.",
  ),
});

const passkeyAssertionSchema = z.object({
  ...credentialShape,
  response: z.object({
    clientDataJSON: base64urlSchema(8192),
    authenticatorData: base64urlSchema(8192),
    signature: base64urlSchema(8192),
  }),
});
export type PasskeyAssertion = z.infer<typeof passkeyAssertionSchema>;

export const passkeySignInRequestSchema = z.strictObject({
  credential: passkeyAssertionSchema.describe(
    "WebAuthn `AuthenticationResponseJSON`.",
  ),
});
