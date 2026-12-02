/*
 * Defence in depth for the page of the native apps' web view. The policy (`build.ts`) already allows only one hashed script
 * and `connect-src` to the page's own address, but a few channels are not covered by `connect-src`: WebRTC, beacons, workers,
 * the camera and the microphone, windows. The page needs none of them, so they are taken away before anything else runs. A
 * name that is absent is skipped; one that cannot be redefined is left (never a throw: the page must still load).
 */

const WINDOW_NAMES = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCDataChannel",
  "WebSocket",
  "EventSource",
  "Worker",
  "SharedWorker",
  "open",
] as const;

const NAVIGATOR_NAMES = [
  "mediaDevices",
  "sendBeacon",
  "serviceWorker",
] as const;

function remove(target: object, name: string): void {
  try {
    Object.defineProperty(target, name, {
      value: undefined,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  } catch {
    // a property that cannot be redefined stays; the policy is the first line anyway
  }
}

export function lockDown(target: {
  navigator?: object;
  [name: string]: unknown;
}): void {
  for (const name of WINDOW_NAMES) remove(target, name);
  if (target.navigator && typeof target.navigator === "object") {
    for (const name of NAVIGATOR_NAMES) remove(target.navigator, name);
  }
}
