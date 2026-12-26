import { z } from "zod";
import { USER_LOCALES, USER_ROLES } from "../enums";
import { isoTimestampSchema, scopeSchema } from "./common";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;
export const DISPLAY_NAME_MAX = 64;

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(32)
  .regex(/^[a-z0-9._-]+$/, {
    error:
      "Username may only contain letters, digits, dots, underscores and hyphens.",
  });

export const passwordSchema = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);

export const displayNameSchema = z.string().trim().min(1).max(DISPLAY_NAME_MAX);

export const roleSchema = z.enum(USER_ROLES);
export const localeSchema = z.enum(USER_LOCALES);

export const userSchema = z
  .object({
    id: z.string(),
    username: z.string(),
    displayName: z.string().nullable(),
    role: roleSchema,
    locale: localeSchema,
  })
  .meta({ id: "User" });
export type User = z.infer<typeof userSchema>;

export const userEnvelopeSchema = z.object({ user: userSchema });

export const setupStatusSchema = z.object({
  needsSetup: z.boolean(),
  /** True while setup is open and the server was started with `HAUSWART_SETUP_TOKEN`. */
  tokenRequired: z.boolean(),
});

export const setupRequestSchema = z.strictObject({
  username: usernameSchema,
  displayName: displayNameSchema,
  password: passwordSchema,
  locale: localeSchema,
  /** Required when the server was started with `HAUSWART_SETUP_TOKEN`; ignored otherwise. */
  setupToken: z.string().max(256).optional(),
});

/**
 * `details.code` of the 400 for a sign-in whose password was right, when the account has two-step
 * sign-in: the code is missing, or it is wrong, expired or used.
 */
export const SECOND_FACTOR_PROBLEMS = [
  "second_factor_required",
  "second_factor_invalid",
] as const;
export type SecondFactorProblem = (typeof SECOND_FACTOR_PROBLEMS)[number];

/** A code of the authenticator app or a recovery code, as typed. */
const secondFactorSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .optional()
  .describe(
    "Two-step sign-in: the 6-digit code of the authenticator app, or a recovery code.",
  );

/**
 * Login accepts any non-empty input so malformed usernames are just "invalid credentials". The password
 * may carry the six digits of a code behind it (`verifyCredentials`).
 */
export const loginRequestSchema = z.strictObject({
  username: z.string().trim().toLowerCase().min(1).max(64),
  password: z
    .string()
    .min(1)
    .max(PASSWORD_MAX + 6),
  code: secondFactorSchema,
});

export const AUTH_KINDS = ["session", "token"] as const;

export const meResponseSchema = z.object({
  user: userSchema,
  auth: z.enum(AUTH_KINDS),
  scopes: z.array(scopeSchema),
  tokenExpiresAt: isoTimestampSchema
    .nullable()
    .optional()
    .describe(
      "For a bearer token: when it ends, null when it never does. A mobile token that is used is renewed by the server, so this moves on. Absent for a session.",
    ),
});

export const updateMeRequestSchema = z
  .strictObject({
    displayName: displayNameSchema.optional(),
    locale: localeSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    error: "Provide at least one field to update.",
  });

/**
 * Self-service password change. The new password follows the same rules as setup and the
 * administrator's reset; the current one is only compared with the stored hash, so like at
 * sign-in any non-empty string is accepted.
 */
export const changePasswordRequestSchema = z
  .strictObject({
    currentPassword: loginRequestSchema.shape.password,
    newPassword: passwordSchema,
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ["newPassword"],
    error: "The new password must differ from the current one.",
  });

export const PLATFORM_MAX = 32;

export const tokenRequestSchema = z.strictObject({
  username: loginRequestSchema.shape.username,
  password: loginRequestSchema.shape.password,
  deviceName: z.string().trim().min(1).max(64),
  platform: z.string().trim().min(1).max(PLATFORM_MAX).optional(),
  code: secondFactorSchema,
});

export const SIGN_IN_CODE_LIFETIME_MS = 5 * 60 * 1000;

export const signInCodeResponseSchema = z.object({
  code: z.string().describe("Shown once, for `POST /auth/token/code`."),
  expiresAt: isoTimestampSchema,
});

export const tokenFromCodeRequestSchema = z.strictObject({
  code: z.string().trim().min(1).max(64),
  deviceName: tokenRequestSchema.shape.deviceName,
  platform: tokenRequestSchema.shape.platform,
});

export const tokenResponseSchema = z.object({
  token: z.string(),
  expiresAt: isoTimestampSchema,
  user: userSchema,
});
