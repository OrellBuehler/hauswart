import {
  VIEWER_PARTS,
  isViewerError,
  type CarViewer,
  type CarViewerOptions,
  type TouchMode,
  type ViewerErrorCode,
  type ViewerPart,
  type ViewerParts,
  type ViewerTheme,
} from "../../src/lib/garage/viewer/types.ts";

/*
 * The page of the native apps' web view: the message protocol between the app and the car viewer. It is the mirror of
 * `shared/.../feature/garage/ModelBridge.kt` (message names and JSON shapes); change both together. Everything the app
 * sends is validated here (the page trusts nothing that arrives as a string), everything the page sends is
 * validated again by the app. This file imports no three.js, so it runs under node and its tests need no WebGL.
 */

/** The longest message the page reads, in UTF-16 units (a part map of 5000 names of 200 characters is under 2 million). */
export const MAX_APP_MESSAGE_CHARS = 2_000_000;
const MAX_PART_NAMES = 5000;
const MAX_NAME_CODE_POINTS = 200;
const MAX_URL_CHARS = 200;

/** The most bytes the page accepts for a model: the server's own limit (25 MiB) and a little more. */
export const MAX_MODEL_BYTES = 26 * 1024 * 1024;

export type AppMessage =
  | { type: "load"; url: string }
  | { type: "setParts"; parts: ViewerParts }
  | { type: "setActive"; part: ViewerPart | null }
  | { type: "setTheme"; theme: ViewerTheme }
  | { type: "setReducedMotion"; reduced: boolean }
  | { type: "setTouchMode"; mode: TouchMode };

export type PageErrorCode =
  | Exclude<ViewerErrorCode, "superseded">
  /** The bytes could not be fetched from the app. */
  | "load_failed";

export type PageMessage =
  | { type: "ready" }
  | { type: "loaded"; nodes: number; triangles: number }
  | { type: "pick"; node: string | null }
  | { type: "error"; code: PageErrorCode }
  | { type: "contextLost" };

const COLOR = /^#[0-9a-fA-F]{6}$/;
const MODEL_URL = /^\/[A-Za-z0-9._\-/]*(\?[A-Za-z0-9._\-=&]*)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseParts(value: unknown): ViewerParts | null {
  if (!isRecord(value)) return null;
  const result: Record<string, string[]> = {};
  let total = 0;
  for (const part of VIEWER_PARTS) {
    const names = value[part];
    if (!Array.isArray(names)) return null;
    for (const name of names) {
      if (
        typeof name !== "string" ||
        Array.from(name).length > MAX_NAME_CODE_POINTS
      ) {
        return null;
      }
    }
    total += names.length;
    if (total > MAX_PART_NAMES) return null;
    result[part] = names as string[];
  }
  return result as unknown as ViewerParts;
}

/** One message of the app, or null for anything that is not exactly a known message (unknown types are ignored). */
export function parseAppMessage(raw: unknown): AppMessage | null {
  if (typeof raw !== "string" || raw.length > MAX_APP_MESSAGE_CHARS)
    return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || typeof data.type !== "string") return null;
  switch (data.type) {
    case "load":
      return typeof data.url === "string" &&
        data.url.length <= MAX_URL_CHARS &&
        MODEL_URL.test(data.url) &&
        !data.url.startsWith("//")
        ? { type: "load", url: data.url }
        : null;
    case "setParts": {
      const parts = parseParts(data.parts);
      return parts ? { type: "setParts", parts } : null;
    }
    case "setActive":
      if (data.part === null) return { type: "setActive", part: null };
      return VIEWER_PARTS.includes(data.part as ViewerPart)
        ? { type: "setActive", part: data.part as ViewerPart }
        : null;
    case "setTheme": {
      const { background, accent } = data;
      if (typeof accent !== "string" || !COLOR.test(accent)) return null;
      if (background !== null && background !== undefined) {
        if (typeof background !== "string" || !COLOR.test(background))
          return null;
      }
      return {
        type: "setTheme",
        theme: { background: (background as string | null) ?? null, accent },
      };
    }
    case "setReducedMotion":
      return typeof data.reduced === "boolean"
        ? { type: "setReducedMotion", reduced: data.reduced }
        : null;
    case "setTouchMode":
      return data.mode === "scroll" || data.mode === "free"
        ? { type: "setTouchMode", mode: data.mode }
        : null;
    default:
      return null;
  }
}

export interface BridgeDeps {
  /** Hands a JSON string to the app. */
  post(message: string): void;
  /** A viewer on a fresh canvas, the old one gone. */
  createViewer(options: CarViewerOptions): CarViewer;
  /** The bytes of the model from the app's own address. */
  fetchModel(url: string): Promise<ArrayBuffer>;
}

const DEFAULT_PARTS: ViewerParts = {
  wheels: [],
  engine: [],
  energy: [],
  body: [],
  accessories: [],
};

export interface Bridge {
  /** Tells the app the page is ready for messages. */
  start(): void;
  /** One message of the app, as the string it was sent as. */
  receive(raw: unknown): void;
}

export function createBridge(deps: BridgeDeps): Bridge {
  let theme: ViewerTheme = { background: null, accent: "#107f6d" };
  let parts: ViewerParts = DEFAULT_PARTS;
  let active: ViewerPart | null = null;
  let reduced = false;
  let touchMode: TouchMode = "scroll";
  let viewer: CarViewer | null = null;
  let generation = 0;

  function post(message: PageMessage): void {
    try {
      deps.post(JSON.stringify(message));
    } catch (error) {
      console.error("posting to the app failed", error);
    }
  }

  function fail(error: unknown, fallback: PageErrorCode): void {
    const code: PageErrorCode =
      isViewerError(error) && error.code !== "superseded"
        ? error.code
        : fallback;
    post({ type: "error", code });
  }

  async function load(url: string): Promise<void> {
    const mine = ++generation;
    viewer?.dispose();
    viewer = null;
    let bytes: ArrayBuffer;
    try {
      bytes = await deps.fetchModel(url);
    } catch (error) {
      if (mine === generation) {
        console.error("the model could not be fetched", error);
        post({ type: "error", code: "load_failed" });
      }
      return;
    }
    if (mine !== generation) return;
    const created = deps.createViewer({
      theme,
      parts,
      touchMode,
      reducedMotion: () => reduced,
    });
    viewer = created;
    created.onPick((node) => post({ type: "pick", node }));
    created.onContextLost(() => post({ type: "contextLost" }));
    created.onError((error) => {
      if (mine === generation) fail(error, "parse_failed");
    });
    try {
      const loaded = await created.load(bytes);
      if (mine !== generation) return;
      created.setActive(active);
      post({
        type: "loaded",
        nodes: loaded.nodes.length,
        triangles: loaded.triangles,
      });
    } catch (error) {
      if (mine !== generation) return;
      if (isViewerError(error) && error.code === "superseded") return;
      created.dispose();
      if (viewer === created) viewer = null;
      fail(error, "parse_failed");
    }
  }

  return {
    start() {
      post({ type: "ready" });
    },
    receive(raw) {
      const message = parseAppMessage(raw);
      if (!message) return;
      switch (message.type) {
        case "load":
          void load(message.url);
          break;
        case "setParts":
          parts = message.parts;
          viewer?.setParts(parts);
          break;
        case "setActive":
          active = message.part;
          viewer?.setActive(active);
          break;
        case "setTheme":
          theme = message.theme;
          viewer?.setTheme(theme);
          break;
        case "setReducedMotion":
          reduced = message.reduced;
          break;
        case "setTouchMode":
          touchMode = message.mode;
          viewer?.setTouchMode(touchMode);
          break;
      }
    },
  };
}
