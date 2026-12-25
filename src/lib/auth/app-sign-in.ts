const MARKER = "#app=";

/**
 * What the QR code for the app holds. The app takes the server's address and the code from it. The
 * code sits in the fragment, so a phone that opens the address in a browser does not send it.
 */
export function appSignInLink(origin: string, code: string): string {
  return `${origin}/login${MARKER}${code}`;
}

export function isAppSignInHash(hash: string): boolean {
  return hash.startsWith(MARKER);
}
