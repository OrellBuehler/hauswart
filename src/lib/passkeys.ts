import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from "@simplewebauthn/browser";
import type { ApiClient } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { Passkey } from "#lib/api/schemas/security.ts";

/** Browsers bind a passkey to a name and refuse to make one for an IP address. */
export function isIpAddress(hostname: string): boolean {
  return hostname.startsWith("[") || /^\d+(\.\d+){3}$/.test(hostname);
}

/** Whether this browser takes passkeys at this address. Only in the browser. */
export function passkeysAvailable(): boolean {
  return (
    window.isSecureContext &&
    browserSupportsWebAuthn() &&
    !isIpAddress(window.location.hostname)
  );
}

/** The browser, the device or the person refused; `exists` when the device has a passkey for this account already. */
export class PasskeyPromptError extends Error {
  readonly exists: boolean;

  constructor(cause: unknown) {
    super("The passkey prompt failed", { cause });
    this.name = "PasskeyPromptError";
    this.exists =
      cause instanceof WebAuthnError &&
      cause.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED";
  }
}

const refused = (cause: unknown) => {
  throw new PasskeyPromptError(cause);
};

export async function signInWithPasskey(api: ApiClient): Promise<void> {
  const { options } = await api.call(endpoints.authPasskeyOptions, {});
  const credential = await startAuthentication({
    optionsJSON: options as never,
  }).catch(refused);
  await api.call(endpoints.authPasskey, { body: { credential } });
}

export async function createPasskey(
  api: ApiClient,
  name: string,
  currentPassword: string,
): Promise<Passkey> {
  const { options } = await api.call(endpoints.passkeysOptions, {
    body: { currentPassword },
  });
  const credential = await startRegistration({
    optionsJSON: options as never,
  }).catch(refused);
  return api.call(endpoints.passkeysCreate, { body: { name, credential } });
}
