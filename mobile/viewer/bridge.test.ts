import { describe, expect, it, vi } from "vitest";
import type {
  CarViewer,
  CarViewerOptions,
  LoadedModel,
} from "../../src/lib/garage/viewer/types.ts";
import { ViewerError } from "../../src/lib/garage/viewer/types.ts";
import { createBridge, parseAppMessage } from "./bridge.ts";

const parts = {
  wheels: ["w1"],
  engine: [],
  energy: [],
  body: ["b"],
  accessories: [],
};

describe("parseAppMessage", () => {
  const ok = (message: unknown) => parseAppMessage(JSON.stringify(message));

  it("reads every known message", () => {
    expect(ok({ type: "load", url: "/model.glb?v=ab12" })).toEqual({
      type: "load",
      url: "/model.glb?v=ab12",
    });
    expect(ok({ type: "setParts", parts })?.type).toBe("setParts");
    expect(ok({ type: "setActive", part: "wheels" })).toEqual({
      type: "setActive",
      part: "wheels",
    });
    expect(ok({ type: "setActive", part: null })).toEqual({
      type: "setActive",
      part: null,
    });
    expect(
      ok({ type: "setTheme", background: null, accent: "#107f6d" }),
    ).toEqual({
      type: "setTheme",
      theme: { background: null, accent: "#107f6d" },
    });
    expect(ok({ type: "setReducedMotion", reduced: true })).toEqual({
      type: "setReducedMotion",
      reduced: true,
    });
    expect(ok({ type: "setTouchMode", mode: "free" })).toEqual({
      type: "setTouchMode",
      mode: "free",
    });
  });

  it("ignores what it does not know and what is malformed", () => {
    expect(ok({ type: "reboot" })).toBeNull();
    expect(ok({ nothing: 1 })).toBeNull();
    expect(parseAppMessage("not json")).toBeNull();
    expect(parseAppMessage(42)).toBeNull();
    expect(parseAppMessage("[]")).toBeNull();
    expect(ok({ type: "load", url: "https://example.org/x" })).toBeNull();
    expect(ok({ type: "load", url: "//example.org/x" })).toBeNull();
    expect(ok({ type: "load", url: "/a b" })).toBeNull();
    expect(ok({ type: "load", url: 5 })).toBeNull();
    expect(ok({ type: "setActive", part: "roof" })).toBeNull();
    expect(
      ok({ type: "setTheme", background: "red", accent: "#107f6d" }),
    ).toBeNull();
    expect(ok({ type: "setTheme", accent: "url(x)" })).toBeNull();
    expect(ok({ type: "setReducedMotion", reduced: "yes" })).toBeNull();
    expect(ok({ type: "setTouchMode", mode: "none" })).toBeNull();
    expect(ok({ type: "setParts", parts: { wheels: [] } })).toBeNull();
    expect(ok({ type: "setParts", parts: { ...parts, body: [1] } })).toBeNull();
    expect(
      ok({ type: "setParts", parts: { ...parts, body: ["x".repeat(201)] } }),
    ).toBeNull();
  });

  it("refuses more names than the server allows and oversized messages", () => {
    const many = Array.from({ length: 5001 }, (_, i) => `n${i}`);
    expect(
      ok({ type: "setParts", parts: { ...parts, body: many } }),
    ).toBeNull();
    expect(parseAppMessage(" ".repeat(2_000_001))).toBeNull();
  });
});

function fakeViewer() {
  const handlers: {
    pick?: (node: string | null) => void;
    lost?: () => void;
    error?: (e: ViewerError) => void;
  } = {};
  const viewer = {
    load: vi.fn(async (): Promise<LoadedModel> => ({
      nodes: ["a", "b"],
      triangles: 12,
      outlines: true,
    })),
    setParts: vi.fn(),
    setActive: vi.fn(),
    setTheme: vi.fn(),
    highlightNode: vi.fn(),
    onPick: vi.fn((cb) => {
      handlers.pick = cb;
      return () => undefined;
    }),
    onContextLost: vi.fn((cb) => {
      handlers.lost = cb;
      return () => undefined;
    }),
    onError: vi.fn((cb) => {
      handlers.error = cb;
      return () => undefined;
    }),
    setTouchMode: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
  };
  return { viewer: viewer as unknown as CarViewer & typeof viewer, handlers };
}

function setup(fetchModel = async () => new ArrayBuffer(8)) {
  const sent: unknown[] = [];
  const fake = fakeViewer();
  const options: CarViewerOptions[] = [];
  const bridge = createBridge({
    post: (message) => sent.push(JSON.parse(message)),
    createViewer: (o) => {
      options.push(o);
      return fake.viewer;
    },
    fetchModel,
  });
  const send = (message: unknown) => bridge.receive(JSON.stringify(message));
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { bridge, sent, fake, options, send, settle };
}

describe("the bridge", () => {
  it("says ready, loads the model and reports it", async () => {
    const { bridge, sent, fake, send, settle, options } = setup();
    bridge.start();
    send({ type: "setTheme", background: null, accent: "#112233" });
    send({ type: "setReducedMotion", reduced: true });
    send({ type: "setParts", parts });
    send({ type: "setActive", part: "wheels" });
    send({ type: "load", url: "/model.glb" });
    await settle();
    expect(sent).toEqual([
      { type: "ready" },
      { type: "loaded", nodes: 2, triangles: 12 },
    ]);
    expect(options[0]?.theme.accent).toBe("#112233");
    expect(options[0]?.reducedMotion?.()).toBe(true);
    expect(options[0]?.parts).toEqual(parts);
    expect(fake.viewer.setActive).toHaveBeenCalledWith("wheels");
  });

  it("forwards later changes to the viewer", async () => {
    const { fake, send, settle } = setup();
    send({ type: "load", url: "/model.glb" });
    await settle();
    send({ type: "setActive", part: null });
    send({ type: "setTouchMode", mode: "free" });
    send({ type: "setTheme", background: "#000000", accent: "#ffffff" });
    expect(fake.viewer.setActive).toHaveBeenLastCalledWith(null);
    expect(fake.viewer.setTouchMode).toHaveBeenCalledWith("free");
    expect(fake.viewer.setTheme).toHaveBeenCalledWith({
      background: "#000000",
      accent: "#ffffff",
    });
  });

  it("passes picks, a lost context and viewer errors on", async () => {
    const { sent, fake, send, settle } = setup();
    send({ type: "load", url: "/model.glb" });
    await settle();
    fake.handlers.pick?.("Wheel_FL");
    fake.handlers.pick?.(null);
    fake.handlers.lost?.();
    fake.handlers.error?.(new ViewerError("parse_failed", "x"));
    expect(sent.slice(1)).toEqual([
      { type: "pick", node: "Wheel_FL" },
      { type: "pick", node: null },
      { type: "contextLost" },
      { type: "error", code: "parse_failed" },
    ]);
  });

  it("reports the code of a model that cannot be shown", async () => {
    const { sent, fake, send, settle } = setup();
    fake.viewer.load.mockRejectedValueOnce(new ViewerError("no_webgl", "x"));
    send({ type: "load", url: "/model.glb" });
    await settle();
    expect(sent).toEqual([{ type: "error", code: "no_webgl" }]);
    expect(fake.viewer.dispose).toHaveBeenCalled();
  });

  it("reports a model that cannot be fetched", async () => {
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { sent, send, settle } = setup(async () => {
      throw new Error("404");
    });
    send({ type: "load", url: "/model.glb" });
    await settle();
    expect(sent).toEqual([{ type: "error", code: "load_failed" }]);
    error.mockRestore();
  });

  it("lets a later load win", async () => {
    let first: (b: ArrayBuffer) => void = () => undefined;
    let calls = 0;
    const { sent, send, settle } = setup(() =>
      ++calls === 1
        ? new Promise<ArrayBuffer>((r) => (first = r))
        : Promise.resolve(new ArrayBuffer(1)),
    );
    send({ type: "load", url: "/model.glb?v=1" });
    send({ type: "load", url: "/model.glb?v=2" });
    await settle();
    first(new ArrayBuffer(1));
    await settle();
    expect(sent).toEqual([{ type: "loaded", nodes: 2, triangles: 12 }]);
  });

  it("ignores garbage without a word", async () => {
    const { sent, bridge, settle } = setup();
    bridge.receive("{");
    bridge.receive({ type: "load", url: "/x" });
    await settle();
    expect(sent).toEqual([]);
  });
});
