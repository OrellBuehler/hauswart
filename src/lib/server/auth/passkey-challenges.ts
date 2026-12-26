export const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
const MAX_OPEN = 10_000;

interface OpenChallenge {
  /** Whose passkey is being added; null for a sign-in, where nobody is known yet. */
  userId: string | null;
  expiresAt: number;
}

/**
 * Challenges handed to a browser and not answered yet. In memory on purpose: they live for minutes, and a
 * restart only means trying again.
 */
const open = new Map<string, OpenChallenge>();

export function rememberChallenge(
  challenge: string,
  userId: string | null,
  now: number,
): void {
  for (const [key, entry] of open) {
    // Oldest first, and all live equally long.
    if (entry.expiresAt > now && open.size < MAX_OPEN) break;
    open.delete(key);
  }
  open.set(challenge, { userId, expiresAt: now + CHALLENGE_LIFETIME_MS });
}

/** Uses a challenge up. False when it is unknown, used, expired or was made for something else. */
export function takeChallenge(
  challenge: string,
  userId: string | null,
  now: number,
): boolean {
  const entry = open.get(challenge);
  open.delete(challenge);
  return (
    entry !== undefined && entry.userId === userId && entry.expiresAt > now
  );
}
