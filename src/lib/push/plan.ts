/** Client-safe logic of web push in the page: what this browser can do, what to call it, and when to renew. */

export type PushSupport =
  /** Push can be switched on (or is). */
  | "ready"
  /** iPhone and iPad: only the app on the home screen may. */
  | "install"
  /** The person refused notifications for this site; only the browser's settings change that. */
  | "denied"
  /** No push in this browser, or the page is not served over https. */
  | "unsupported";

export function pushSupport(browser: {
  /** Service worker, `PushManager` and `Notification` are all there. */
  capable: boolean;
  permission: NotificationPermission | null;
  userAgent: string;
  maxTouchPoints: number;
  /** Runs as an installed app. */
  standalone: boolean;
}): PushSupport {
  if (!browser.capable) {
    return isAppleMobile(browser) && !browser.standalone
      ? "install"
      : "unsupported";
  }
  return browser.permission === "denied" ? "denied" : "ready";
}

/** An iPad says it is a Mac; no Mac has a touch screen. */
export function isAppleMobile(browser: {
  userAgent: string;
  maxTouchPoints: number;
}) {
  return (
    /iPhone|iPad|iPod/.test(browser.userAgent) ||
    (/Macintosh/.test(browser.userAgent) && browser.maxTouchPoints > 1)
  );
}

const BROWSERS: [RegExp, string][] = [
  [/Edg(?:A|iOS)?\//, "Edge"],
  [/OPR\//, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPod/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Windows/, "Windows"],
  [/Macintosh/, "Mac"],
  [/Linux/, "Linux"],
];

/** "Chrome, Android": what the list of devices calls this browser. The installed app on an iPhone names no browser. */
export function deviceLabel(browser: {
  userAgent: string;
  maxTouchPoints: number;
}): string {
  const find = (list: [RegExp, string][]) =>
    list.find(([pattern]) => pattern.test(browser.userAgent))?.[1];
  const system = find(SYSTEMS);
  const names = [
    find(BROWSERS),
    system === "Mac" && isAppleMobile(browser) ? "iPad" : system,
  ].filter(Boolean);
  return names.join(", ") || "Browser";
}

/** What this browser remembers of having push switched on (`localStorage`). */
export interface PushMarker {
  userId: string;
  /** The device's id on the server. */
  id: string;
  endpoint: string;
  /** When the server last heard of it, ms since epoch. */
  at: number;
}

export const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * What an opened app does about push: nothing, tell the server about this browser again (`renew`: once a day, after a new
 * login and when the browser changed its address), or end the subscription (`end`: somebody else signed in here, or the
 * person took the permission back).
 */
export function pushPlan(
  marker: PushMarker | null,
  now: {
    userId: string;
    granted: boolean;
    /** The address the browser is subscribed with, null when it is not. */
    endpoint: string | null;
    time: number;
  },
): "nothing" | "renew" | "end" {
  if (!marker) return "nothing";
  if (marker.userId !== now.userId || !now.granted) return "end";
  return marker.endpoint !== now.endpoint ||
    now.time - marker.at > RENEW_AFTER_MS
    ? "renew"
    : "nothing";
}
