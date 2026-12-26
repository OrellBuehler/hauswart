import { FROM_URL_ERROR_CODES } from "#lib/api/schemas/attachments.ts";
import {
  HostPolicyError,
  HostUnresolvedError,
  resolvePublicUrl,
  type PublicTarget,
} from "./host-policy";

/**
 * Downloads a file from an address a person or an assistant gave, for attaching it somewhere. This is the one place where the
 * server fetches an address nobody vetted when it was saved, so everything is strict:
 *
 * - every request, the first and each redirect, passes `resolvePublicUrl` (http and https, no credentials, standard ports,
 *   public addresses only, every address a name resolves to); a redirect to anything else is refused
 * - the name is resolved **once** per request, and the connection is made to one of the addresses that were checked, with the
 *   name as `Host` (and, for https, as the name the certificate is verified against): a name that answers differently the
 *   next time (DNS rebinding) is of no use, there is no next time
 * - redirects are followed by hand, `maxRedirects` at most (`too_many_redirects` beyond that)
 * - one timeout covers the whole exchange, name lookups and body included (`unreachable`)
 * - the body is read with a cap and the read stops when it is reached (`too_large`)
 * - the request carries a plain user agent and an `Accept` header and nothing of the household
 * - what the caller is told must not map the network: a name that resolves to a non-public address, a name that does not
 *   resolve and a connection that fails are one answer (`unreachable`, the same sentence); only what the text of the
 *   address alone decides is `blocked_host`. The difference goes to the log (`net.public_fetch_failed`), as a reason.
 */

export type FromUrlErrorCode = (typeof FROM_URL_ERROR_CODES)[number];

export class PublicFetchError extends Error {
  override name = "PublicFetchError";
  constructor(
    readonly code: FromUrlErrorCode,
    message: string,
    readonly options: { status?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
  }

  /** The status code of the answer, for `upstream_status`. */
  get status(): number | undefined {
    return this.options.status;
  }
}

export const PUBLIC_FETCH_TIMEOUT_MS = 15_000;
export const PUBLIC_FETCH_MAX_REDIRECTS = 3;
/** The addresses of one name that are tried, one after the other, when the connection to the first fails. */
export const PUBLIC_FETCH_MAX_ADDRESSES = 3;

export interface PublicFetchOptions {
  /** The most bytes of the body; a longer one is `too_large`. */
  maxBytes: number;
  userAgent: string;
  /** The `Accept` header. */
  accept: string;
  /** For the whole exchange, body included. Default `PUBLIC_FETCH_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Default `PUBLIC_FETCH_MAX_REDIRECTS`. */
  maxRedirects?: number;
}

export interface PublicFile {
  bytes: Uint8Array;
  /** The address the bytes came from, after redirects. */
  url: URL;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * What the caller reads for a refusal the text of the address decided: the policy's sentence, except for loopback, which is
 * not for anybody here (its sentence names administrators).
 */
const blockedMessage = (err: HostPolicyError) =>
  `This address is not allowed: ${
    err.reason === "loopback"
      ? "Loopback addresses are not allowed."
      : err.message
  }`;

/** One sentence for every way a name or a connection can fail, so that none of them says what a name resolves to. */
const UNREACHABLE_MESSAGE = "The address could not be reached.";
const TIMEOUT_MESSAGE = "The server did not answer in time.";

async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch (err) {
    // The connection is dropped either way; say so in the log by name only.
    console.warn(
      JSON.stringify({
        event: "net.public_fetch_discard_failed",
        name: err instanceof Error ? err.name : "NonError",
      }),
    );
  }
}

/** Reads a body, stopping with `too_large` as soon as it is longer than `max`. */
async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) {
    await discard(res);
    throw new PublicFetchError("too_large", "The file is too large.");
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new PublicFetchError("too_large", "The file is too large.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** A short token that is safe to log: a class name or an error code, never anything the message or the address could carry. */
const token = (value: unknown): string | undefined =>
  typeof value === "string" && /^[A-Za-z0-9_]{1,64}$/.test(value)
    ? value
    : undefined;

/** The log line of a download that failed for a reason the server turns into a code: the reason, never the address. */
function logFailure(
  code: FromUrlErrorCode,
  reason: string,
  extra: Record<string, string | undefined> = {},
): void {
  const fields = Object.fromEntries(
    Object.entries(extra).filter(([, value]) => value !== undefined),
  );
  console.warn(
    JSON.stringify({
      event: "net.public_fetch_failed",
      code,
      reason,
      ...fields,
    }),
  );
}

/**
 * Turns whatever a request or a body read threw into the error the caller reports, and logs what it was. A refusal that the
 * text of the address decided is `blocked_host`; one that rests on what a name resolves to, a name that does not resolve and
 * every failure of the connection are `unreachable` with one sentence (a timeout has its own, which says nothing of names).
 */
function classify(err: unknown): PublicFetchError {
  if (err instanceof PublicFetchError) return err;
  if (err instanceof HostPolicyError) {
    if (err.viaName) {
      logFailure("unreachable", err.reason, { via: "name" });
      return new PublicFetchError("unreachable", UNREACHABLE_MESSAGE, {
        cause: err,
      });
    }
    logFailure("blocked_host", err.reason, { via: "address" });
    return new PublicFetchError("blocked_host", blockedMessage(err), {
      cause: err,
    });
  }
  if (err instanceof HostUnresolvedError) {
    logFailure("unreachable", "unresolved");
    return new PublicFetchError("unreachable", UNREACHABLE_MESSAGE, {
      cause: err,
    });
  }
  const timedOut =
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError");
  if (timedOut) {
    logFailure("unreachable", "timeout");
  } else {
    logFailure("unreachable", "connect", {
      error: err instanceof Error ? (token(err.name) ?? "Error") : "NonError",
      errno:
        err instanceof Error
          ? token((err as { code?: unknown }).code)
          : undefined,
    });
  }
  return new PublicFetchError(
    "unreachable",
    timedOut ? TIMEOUT_MESSAGE : UNREACHABLE_MESSAGE,
    { cause: err },
  );
}

/** The address of a request that is made to `address` instead of to the name in `url`. */
function pinnedUrl(url: URL, address: string): URL {
  const pinned = new URL(url.href);
  pinned.hostname = address.includes(":") ? `[${address}]` : address;
  return pinned;
}

/**
 * Sends one request to `url`, a GET or, with a `body`, a POST. A host that is a name goes to the addresses that were checked for it (`target`), the first
 * one that can be connected to answers: the URL carries the address, the name travels as the `Host` header and, for https,
 * as the name the certificate is verified against (Bun's `tls.serverName`; the host of the URL, an address, is not what is
 * verified). A failure to connect or to verify moves on to the next address, up to `PUBLIC_FETCH_MAX_ADDRESSES`; an answer
 * of any status is final. The environment's proxy is switched off for the request (Bun versions that know the option; a
 * proxy would be handed the checked address all the same, never the name).
 */
async function request(
  url: URL,
  target: PublicTarget,
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: Uint8Array<ArrayBuffer>,
): Promise<Response> {
  const base: BunFetchRequestInit = {
    ...(body ? { method: "POST", body } : { method: "GET" }),
    redirect: "manual",
    signal,
    proxy: false,
  };
  if (!target.named || target.addresses.length === 0) {
    return fetch(url.href, { ...base, headers });
  }
  const name = url.hostname.replace(/\.$/, "");
  let failure: unknown;
  for (const address of target.addresses.slice(0, PUBLIC_FETCH_MAX_ADDRESSES)) {
    try {
      return await fetch(pinnedUrl(url, address).href, {
        ...base,
        headers: { ...headers, host: url.host },
        ...(url.protocol === "https:" ? { tls: { serverName: name } } : {}),
      });
    } catch (err) {
      // The time is up for everybody: no other address will do better.
      if (signal.aborted) throw err;
      failure = err;
    }
  }
  throw failure;
}

/**
 * Posts `body` to an address a browser gave (a push service) under the same rules, and answers the status alone: a redirect
 * is not followed and what the server says is not read.
 */
export async function postPublic(
  address: string,
  options: {
    headers: Record<string, string>;
    body: Uint8Array<ArrayBuffer>;
    timeoutMs?: number;
  },
): Promise<number> {
  const signal = AbortSignal.timeout(
    options.timeoutMs ?? PUBLIC_FETCH_TIMEOUT_MS,
  );
  try {
    const url = new URL(address);
    const target = await resolvePublicUrl(url, { signal });
    const res = await request(
      url,
      target,
      options.headers,
      signal,
      options.body,
    );
    await discard(res);
    return res.status;
  } catch (err) {
    throw classify(err);
  }
}

export async function fetchPublicFile(
  address: string,
  options: PublicFetchOptions,
): Promise<PublicFile> {
  const signal = AbortSignal.timeout(
    options.timeoutMs ?? PUBLIC_FETCH_TIMEOUT_MS,
  );
  const maxRedirects = options.maxRedirects ?? PUBLIC_FETCH_MAX_REDIRECTS;
  try {
    let current = new URL(address);
    for (let redirects = 0; ; redirects += 1) {
      const target = await resolvePublicUrl(current, { signal });
      const res = await request(
        current,
        target,
        { accept: options.accept, "user-agent": options.userAgent },
        signal,
      );
      if (REDIRECTS.has(res.status)) {
        await discard(res);
        const location = res.headers.get("location");
        if (!location || !URL.canParse(location, current)) {
          throw new PublicFetchError(
            "upstream_status",
            `The server answered ${res.status} without a usable address to go to.`,
            { status: res.status },
          );
        }
        if (redirects >= maxRedirects) {
          throw new PublicFetchError(
            "too_many_redirects",
            `The address redirects more than ${maxRedirects} times.`,
          );
        }
        current = new URL(location, current);
        continue;
      }
      if (!res.ok) {
        await discard(res);
        throw new PublicFetchError(
          "upstream_status",
          `The server answered ${res.status}.`,
          { status: res.status },
        );
      }
      return { bytes: await readCapped(res, options.maxBytes), url: current };
    }
  } catch (err) {
    throw classify(err);
  }
}
