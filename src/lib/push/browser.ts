import { api } from "#lib/api/browser.ts";
import { ApiError } from "#lib/api/errors.ts";
import { endpoints } from "#lib/api/registry.ts";
import { PUSH_LABEL_MAX, type PushDevice } from "#lib/api/schemas/push.ts";
import { SKIP_WAITING } from "#lib/pwa/worker.ts";
import {
  deviceLabel,
  pushPlan,
  pushSupport,
  type PushMarker,
  type PushSupport,
} from "./plan";

/** Web push in the page: the browser's half of `/me/push-devices`. The decisions are in `plan.ts`. */

const MARKER_KEY = "hauswart-push";

function readMarker(): PushMarker | null {
  const stored = localStorage.getItem(MARKER_KEY);
  return stored ? (JSON.parse(stored) as PushMarker) : null;
}

function writeMarker(marker: PushMarker | null): void {
  if (marker) localStorage.setItem(MARKER_KEY, JSON.stringify(marker));
  else localStorage.removeItem(MARKER_KEY);
}

const capable = () =>
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

export function currentSupport(): PushSupport {
  return pushSupport({
    capable: capable(),
    permission: "Notification" in window ? Notification.permission : null,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: matchMedia("(display-mode: standalone)").matches,
  });
}

/** The id this browser has in the person's list of devices, null while push is off here. */
export function thisDeviceId(userId: string): string | null {
  const marker = readMarker();
  return marker?.userId === userId ? marker.id : null;
}

/** Undefined where no worker is registered: `bun dev` and pages without https. */
async function pushManager(): Promise<PushManager | undefined> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  // A worker of an older release that is still in charge may not know what a push is.
  registration?.waiting?.postMessage({ type: SKIP_WAITING });
  return registration?.pushManager;
}

const sameKey = (key: ArrayBuffer | null, publicKey: string) =>
  key !== null &&
  btoa(String.fromCharCode(...new Uint8Array(key)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "") === publicKey;

/** The browser's subscription for this server's key, made when there is none (or one for another key). */
async function subscribe(
  manager: PushManager,
  publicKey: string,
): Promise<PushSubscription> {
  const current = await manager.getSubscription();
  if (current) {
    if (sameKey(current.options.applicationServerKey, publicKey)) {
      return current;
    }
    await current.unsubscribe();
  }
  return manager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  });
}

function requestBody(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  return {
    endpoint: endpoint!,
    keys: { p256dh: keys!.p256dh!, auth: keys!.auth! },
    label: deviceLabel(navigator).slice(0, PUSH_LABEL_MAX),
  };
}

const remember = (userId: string, device: PushDevice, endpoint: string) =>
  writeMarker({ userId, id: device.id, endpoint, at: Date.now() });

/**
 * Switches push on for this browser. Call it straight from the tap: the browser asks for the permission only then. False
 * when the person said no.
 */
export async function switchPushOn(
  userId: string,
  publicKey: string,
): Promise<boolean> {
  if ((await Notification.requestPermission()) !== "granted") return false;
  const manager = await pushManager();
  if (!manager) throw new Error("no service worker");
  // One that is still there may be dead: its push service refused it, which only the server knows.
  await (await manager.getSubscription())?.unsubscribe();
  const subscription = await subscribe(manager, publicKey);
  const device = await api.call(endpoints.pushDevicesCreate, {
    body: requestBody(subscription),
  });
  remember(userId, device, subscription.endpoint);
  return true;
}

/** Ends the subscription in the browser and forgets it here; the server's row is not touched. */
async function unsubscribe(): Promise<void> {
  writeMarker(null);
  if (!capable()) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const subscription = await registration?.pushManager.getSubscription();
  await subscription?.unsubscribe();
}

/** Removes a device from the person's list; for this one the browser's subscription ends too. */
export async function removePushDevice(
  userId: string,
  id: string,
): Promise<void> {
  const here = thisDeviceId(userId) === id;
  await api.call(endpoints.pushDevicesDelete, { params: { id } });
  if (here) await unsubscribe();
}

/** Before signing out: the server drops the device with the session, the browser its subscription here. */
export const endPushHere = unsubscribe;

/** After a login: the next opened page tells the server about the new session. */
export function expirePushMarker(): void {
  const marker = readMarker();
  if (marker) writeMarker({ ...marker, at: 0 });
}

/**
 * Keeps push going when the app is opened, see `pushPlan`. Answers "lost" when the server no longer knows this device
 * (removed in the list of devices, or signed out by a password change): push is off here then, and the person is told.
 */
export async function keepPush(userId: string): Promise<"ok" | "lost"> {
  const marker = readMarker();
  if (!marker || !capable()) return "ok";
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration) return "ok";
  const subscription = await registration.pushManager.getSubscription();
  const plan = pushPlan(marker, {
    userId,
    granted: Notification.permission === "granted",
    endpoint: subscription?.endpoint ?? null,
    time: Date.now(),
  });
  if (plan === "nothing") return "ok";
  if (plan === "end") {
    await unsubscribe();
    return "ok";
  }
  const { publicKey } = await api.call(endpoints.pushDevicesList);
  const renewed = await subscribe(registration.pushManager, publicKey);
  try {
    const device = await api.call(endpoints.pushDevicesRenew, {
      params: { id: marker.id },
      body: requestBody(renewed),
    });
    remember(userId, device, renewed.endpoint);
    return "ok";
  } catch (err) {
    if (!(err instanceof ApiError && err.code === "not_found")) throw err;
    await unsubscribe();
    return "lost";
  }
}
