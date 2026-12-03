/*
 * The public surface of the car viewer. This folder is plain TypeScript on top of three.js: no Svelte, no `$app/*`, no
 * Paraglide and no API client, and everything it needs comes in through arguments. A page that is bundled on its own
 * (the web view of a native app) can use it and drive it through messages.
 */

/** The parts a model's nodes can belong to. */
export const VIEWER_PARTS = [
  "wheels",
  "engine",
  "energy",
  "body",
  "accessories",
] as const;
export type ViewerPart = (typeof VIEWER_PARTS)[number];

/** The names of the nodes of each part, as written in the file (the `name` of the node in the glTF JSON). */
export type ViewerParts = Readonly<Record<ViewerPart, readonly string[]>>;

/** The part map of a model nobody has assigned anything in. */
export const NO_PARTS: ViewerParts = {
  wheels: [],
  engine: [],
  energy: [],
  body: [],
  accessories: [],
};

export interface ViewerTheme {
  /**
   * The colour behind the model: `#rrggbb`, `rgb()`, `hsl()` or a colour name (what three.js can read, so no `oklch()`).
   * null leaves the canvas transparent, so the page shows through.
   */
  background: string | null;
  /** The colour of the tint and the outline of what stands out. */
  accent: string;
}

/**
 * What a finger on the canvas does. `scroll`: a swipe that starts in the canvas scrolls the page when it goes up or
 * down and turns the car when it goes sideways, two fingers zoom. `free`: the canvas takes every gesture.
 * (A mouse is not affected.)
 */
export type TouchMode = "scroll" | "free";

export type ViewerErrorCode =
  /** No WebGL 2 context could be made. */
  | "no_webgl"
  /** The bytes are no model three.js can read. */
  | "parse_failed"
  /** The model has nothing to draw. */
  | "no_meshes"
  /** The model has more triangles or vertices than the viewer draws (`MAX_TRIANGLES`, `MAX_VERTICES`). */
  | "too_heavy"
  /** The model's size is no usable box: not finite, or turned inside out. */
  | "degenerate"
  /** Another `load` or `dispose` came first; nothing to tell the person. */
  | "superseded";

export class ViewerError extends Error {
  readonly code: ViewerErrorCode;

  constructor(code: ViewerErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ViewerError";
    this.code = code;
  }
}

export function isViewerError(err: unknown): err is ViewerError {
  return err instanceof ViewerError;
}

export interface CarViewerOptions {
  theme: ViewerTheme;
  /** The part map; `setParts` changes it later. */
  parts?: ViewerParts;
  /** Whether motion is unwelcome; asked again for every change. Default: the `prefers-reduced-motion` media query. */
  reducedMotion?: () => boolean;
  touchMode?: TouchMode;
}

export interface LoadedModel {
  /** The names of the named nodes of the model's scene, each once, in file order (cut like the server cuts them). */
  nodes: string[];
  triangles: number;
  /** Whether nodes that stand out get an outline (not for a model with very many triangles). */
  outlines: boolean;
}

export interface CarViewer {
  /**
   * Shows a binary glTF. Rejects with a `ViewerError` (`no_webgl`, `parse_failed`, `no_meshes`, `too_heavy`,
   * `degenerate`, or `superseded` when a later `load` or `dispose` came first). A model already shown is replaced;
   * a model that fails leaves nothing of itself in the scene.
   */
  load(bytes: ArrayBuffer): Promise<LoadedModel>;
  /** Which nodes belong to which part; the parts move out and the rest dims by `setActive`. */
  setParts(parts: ViewerParts): void;
  /** The part to pull out of the car and stand out; null puts everything back. A part without nodes counts as null. */
  setActive(part: ViewerPart | null): void;
  setTheme(theme: ViewerTheme): void;
  /** Makes one node stand out, without moving it, and dims the rest (for choosing a node from a list); null ends it. */
  highlightNode(name: string | null): void;
  /**
   * Called with a click or tap (not a drag) on the model: the file name of the nearest node that has a part, else
   * of the nearest named node, null on the background. Returns the function that removes the callback.
   */
  onPick(callback: (node: string | null) => void): () => void;
  /** Called when the browser takes the WebGL context away; the viewer is dead then, make a new one. */
  onContextLost(callback: () => void): () => void;
  /**
   * Called when an update of the shown model (parts, highlight, theme, a frame) fails: the viewer stops drawing and
   * shows the model's own materials, make a new one. The error is a `ViewerError` (`parse_failed`).
   */
  onError(callback: (error: ViewerError) => void): () => void;
  setTouchMode(mode: TouchMode): void;
  /** Takes the size of the canvas as it is now (also done when the canvas resizes). */
  resize(): void;
  /** Frees everything: geometries, materials, textures, render targets, the renderer and its context. */
  dispose(): void;
}
