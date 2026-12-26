import { describe, expect, it } from "vitest";
import { deviceLabel, pushPlan, pushSupport, RENEW_AFTER_MS } from "./plan";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const IPHONE_APP =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0";
const FIREFOX =
  "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

describe("deviceLabel", () => {
  it.each([
    [IPHONE, 5, "Safari, iPhone"],
    [IPHONE_APP, 5, "iPhone"],
    [MAC, 0, "Safari, Mac"],
    [MAC, 5, "Safari, iPad"],
    [ANDROID, 5, "Chrome, Android"],
    [EDGE, 0, "Edge, Windows"],
    [FIREFOX, 0, "Firefox, Linux"],
    ["something else", 0, "Browser"],
  ])("%s", (userAgent, maxTouchPoints, label) => {
    expect(deviceLabel({ userAgent, maxTouchPoints })).toBe(label);
  });
});

describe("pushSupport", () => {
  const browser = {
    capable: true,
    permission: "default" as const,
    userAgent: ANDROID,
    maxTouchPoints: 5,
    standalone: false,
  };

  it("is ready until the person says no", () => {
    expect(pushSupport(browser)).toBe("ready");
    expect(pushSupport({ ...browser, permission: "granted" })).toBe("ready");
    expect(pushSupport({ ...browser, permission: "denied" })).toBe("denied");
  });

  it("asks to install the app on an iPhone or iPad, where a tab has no push", () => {
    const tab = { ...browser, capable: false, permission: null };
    expect(pushSupport({ ...tab, userAgent: IPHONE })).toBe("install");
    expect(pushSupport({ ...tab, userAgent: MAC })).toBe("install");
    expect(pushSupport({ ...tab, userAgent: IPHONE, standalone: true })).toBe(
      "unsupported",
    );
    expect(pushSupport({ ...tab, userAgent: MAC, maxTouchPoints: 0 })).toBe(
      "unsupported",
    );
    expect(pushSupport(tab)).toBe("unsupported");
  });
});

describe("pushPlan", () => {
  const marker = { userId: "anna", id: "d1", endpoint: "https://a", at: 1000 };
  const now = {
    userId: "anna",
    granted: true,
    endpoint: "https://a",
    time: 2000,
  };

  it("does nothing where push was never switched on, or was renewed today", () => {
    expect(pushPlan(null, now)).toBe("nothing");
    expect(pushPlan(marker, now)).toBe("nothing");
  });

  it("renews once a day, after a login and when the address changed or is gone", () => {
    expect(pushPlan(marker, { ...now, time: 1001 + RENEW_AFTER_MS })).toBe(
      "renew",
    );
    expect(
      pushPlan({ ...marker, at: 0 }, { ...now, time: Date.UTC(2026, 5, 15) }),
    ).toBe("renew");
    expect(pushPlan(marker, { ...now, endpoint: "https://b" })).toBe("renew");
    expect(pushPlan(marker, { ...now, endpoint: null })).toBe("renew");
  });

  it("ends for another person and when the permission was taken back", () => {
    expect(pushPlan(marker, { ...now, userId: "ben" })).toBe("end");
    expect(pushPlan(marker, { ...now, granted: false })).toBe("end");
  });
});
