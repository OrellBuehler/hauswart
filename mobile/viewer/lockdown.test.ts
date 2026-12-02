import { describe, expect, it } from "vitest";
import { lockDown } from "./lockdown.ts";

const windowNames = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCDataChannel",
  "WebSocket",
  "EventSource",
  "Worker",
  "SharedWorker",
  "open",
];
const navigatorNames = ["mediaDevices", "sendBeacon", "serviceWorker"];

function fake() {
  const target: Record<string, unknown> = { navigator: {}, fetch: () => 1 };
  for (const name of windowNames) target[name] = function () {};
  for (const name of navigatorNames)
    (target.navigator as Record<string, unknown>)[name] = {};
  return target;
}

describe("lockDown", () => {
  it("removes every channel the policy does not cover", () => {
    const target = fake();
    lockDown(target);
    for (const name of windowNames) expect(target[name], name).toBeUndefined();
    for (const name of navigatorNames)
      expect(
        (target.navigator as Record<string, unknown>)[name],
        name,
      ).toBeUndefined();
  });

  it("cannot be undone by the page", () => {
    const target = fake();
    lockDown(target);
    expect(() => {
      "use strict";
      target.WebSocket = function () {};
    }).toThrow();
    expect(() =>
      Object.defineProperty(target, "Worker", { value: function () {} }),
    ).toThrow();
    expect(() =>
      Object.defineProperty(target.navigator, "mediaDevices", { value: {} }),
    ).toThrow();
    expect(target.WebSocket).toBeUndefined();
  });

  it("leaves what the page needs alone", () => {
    const target = fake();
    const fetchBefore = target.fetch;
    lockDown(target);
    expect(target.fetch).toBe(fetchBefore);
  });

  it("does not throw for names that are absent, a missing navigator or one that cannot be redefined", () => {
    expect(() => lockDown({})).not.toThrow();
    expect(() => lockDown({ navigator: {} })).not.toThrow();
    const sealed: Record<string, unknown> = { navigator: {} };
    Object.defineProperty(sealed, "WebSocket", {
      value: 1,
      configurable: false,
    });
    Object.defineProperty(sealed.navigator, "serviceWorker", {
      value: 2,
      configurable: false,
    });
    expect(() => lockDown(sealed)).not.toThrow();
    expect(sealed.Worker).toBeUndefined();
    expect(sealed.WebSocket).toBe(1);
  });

  it("works on the globals of the engine that runs the test", () => {
    const target = {
      navigator: {},
    } as unknown as Parameters<typeof lockDown>[0];
    expect(() => lockDown(target)).not.toThrow();
  });
});
