export const API_PREFIX = "/api/v1";
/** An endpoint gets a path under the next version when v1 cannot change without breaking released apps (`.claude/rules/api-versions.md`). */
export const API_VERSIONS = ["v1", "v2"] as const;
export const VERSIONED_API_PATH = new RegExp(
  `^/api/(${API_VERSIONS.join("|")})/`,
);
export const MCP_PATH = `${API_PREFIX}/mcp`;
export const SESSION_COOKIE = "hauswart_session";

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_REPLAYED_HEADER = "Idempotency-Replayed";
export const IDEMPOTENCY_KEY_MIN_LENGTH = 8;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
