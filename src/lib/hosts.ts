/**
 * Host names as the household's integration allow-list writes them: a host name or address,
 * optionally with a port (`docs.example.org`, `nas.example.org:8000`, `[fd00::5]:8000`).
 * Client-safe: the settings page uses the same normalisation as the server.
 */

const ENTRY = /^(\[[0-9a-fA-F:.]+\]|[^\s/\\:@?#[\]*]+)(?::(\d{1,5}))?$/;

/** The URL parser's host: lower case, IDN as punycode, IP spellings canonical, no trailing dot. */
function canonicalHost(hostname: string): string {
  return hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
}

/** `host` or `host:port` in canonical form, or null when the entry is not a host name or address. */
export function normalizeHostEntry(input: string): string | null {
  const match = ENTRY.exec(input.trim());
  if (!match) return null;
  let host: string;
  try {
    host = canonicalHost(new URL(`http://${match[1]}`).hostname);
  } catch {
    return null;
  }
  if (host === "") return null;
  if (match[2] === undefined) return host;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${host}:${port}`;
}
