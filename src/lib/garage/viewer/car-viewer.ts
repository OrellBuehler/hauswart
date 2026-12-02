import {
  Box3,
  CanvasTexture,
  Color,
  DirectionalLight,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NeutralToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Group,
  type Object3D,
  type WebGLRenderTarget,
} from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { explodeOffset, type Vec3 } from "../explode";
import {
  assertUsableSize,
  fitDistance,
  threeQuarterDirection,
  zoomLimits,
} from "./camera";
import { disposeObject, runAll } from "./dispose";
import {
  createLoader,
  inspectScene,
  parseModel,
  triangleCount,
  type ModelContents,
} from "./load-model";
import { eased, TRANSITION_MS, transitionProgress } from "./motion";
import { nodeName } from "./names";
import { isTap, resolvePick, type PointerSample } from "./pick";
import {
  NO_PARTS,
  ViewerError,
  VIEWER_PARTS,
  type CarViewer,
  type CarViewerOptions,
  type LoadedModel,
  type TouchMode,
  type ViewerPart,
  type ViewerParts,
  type ViewerTheme,
} from "./types";
import {
  createVisual,
  disposeVisual,
  showVisual,
  type MeshVisual,
} from "./visuals";

/** The device pixel ratio is capped here: a phone's 3x would draw nine times the pixels of 1x for no visible gain. */
export const MAX_PIXEL_RATIO = 2;
/** Above this many triangles the model is still shown, but its nodes get no outline. */
export const HEAVY_TRIANGLES = 600_000;
const FOV_DEG = 35;

interface Mover {
  node: Object3D;
  part: ViewerPart;
  rest: Vector3;
  /** The offset at full explosion, in the node's parent's space. */
  local: Vector3;
  amount: number;
  from: number;
  goal: number;
}

interface MeshEntry {
  visual: MeshVisual;
  /** The part of the nearest node above (or the mesh itself) that has one. */
  part: ViewerPart | null;
  dim: number;
  emph: number;
  fromDim: number;
  fromEmph: number;
  goalDim: number;
  goalEmph: number;
}

interface Model {
  root: Group;
  entries: MeshEntry[];
  named: Map<string, Object3D[]>;
  movers: Mover[];
  centre: Vector3;
  size: Vec3;
  outlines: boolean;
  triangles: number;
  shadow: Mesh | null;
  light: DirectionalLight;
}

const toVec3 = (v: Vector3): Vec3 => [v.x, v.y, v.z];

/** A soft dark patch on the ground below the car, so it does not float. null without a 2D canvas. */
function createShadow(): Mesh | null {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(0,0,0,0.5)");
  gradient.addColorStop(0.5, "rgba(0,0,0,0.24)");
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const mesh = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = -1;
  mesh.raycast = () => undefined;
  return mesh;
}

class Viewer implements CarViewer {
  private theme: ViewerTheme;
  private parts: ViewerParts;
  private active: ViewerPart | null = null;
  private highlight: string | null = null;
  private touchMode: TouchMode;
  private readonly reducedMotion: () => boolean;

  private renderer: WebGLRenderer | null = null;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV_DEG, 1, 0.1, 100);
  private controls: OrbitControls | null = null;
  private loader: GLTFLoader | null = null;
  private environment: WebGLRenderTarget | null = null;
  private model: Model | null = null;
  private readonly accent = new Color();
  private assigned = new Set<string>();

  private readonly pickCallbacks = new Set<(node: string | null) => void>();
  private readonly lostCallbacks = new Set<() => void>();
  private readonly errorCallbacks = new Set<(error: ViewerError) => void>();

  private frame = 0;
  private inView = true;
  private visible = true;
  private lost = false;
  private failed = false;
  private disposed = false;
  private loadToken = 0;
  private transition: { start: number; duration: number } | null = null;
  private interacted = false;
  private engaged = false;
  private width = 0;
  private height = 0;
  private ratio = 1;

  private pressed = new Set<number>();
  private down: PointerSample | null = null;
  private gesture = false;

  private readonly listeners = new AbortController();
  private readonly resizeObserver: ResizeObserver | null;
  private readonly intersectionObserver: IntersectionObserver | null;
  private readonly raycaster = new Raycaster();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    options: CarViewerOptions,
  ) {
    this.theme = options.theme;
    this.parts = options.parts ?? NO_PARTS;
    this.touchMode = options.touchMode ?? "scroll";
    this.reducedMotion =
      options.reducedMotion ??
      (() => matchMedia("(prefers-reduced-motion: reduce)").matches);
    this.accent.set(this.theme.accent);
    this.assigned = this.assignedNames();

    const { signal } = this.listeners;
    // Registered before the controls', which take the wheel: a page scrolled with the wheel must not zoom the car
    // while the pointer passes over it. A click on the canvas (or the trackpad's pinch, which comes as ctrl+wheel)
    // lets it zoom.
    canvas.addEventListener(
      "wheel",
      (event) => {
        if (!this.engaged && !event.ctrlKey && !event.metaKey) {
          event.stopImmediatePropagation();
        }
      },
      { capture: true, passive: true, signal },
    );
    canvas.addEventListener("pointerdown", (e) => this.onDown(e), { signal });
    canvas.addEventListener("pointerup", (e) => this.onUp(e), { signal });
    canvas.addEventListener("pointercancel", (e) => this.onCancel(e), {
      signal,
    });
    canvas.addEventListener(
      "pointerleave",
      (event) => {
        if (event.pointerType === "mouse") this.engaged = false;
      },
      { signal },
    );
    canvas.addEventListener(
      "webglcontextlost",
      () => this.handleContextLost(),
      {
        signal,
      },
    );
    document.addEventListener(
      "visibilitychange",
      () => this.updateVisibility(),
      { signal },
    );
    this.resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => this.resize());
    this.resizeObserver?.observe(canvas);
    this.intersectionObserver =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries) => {
            const last = entries[entries.length - 1];
            if (last) {
              this.inView = last.isIntersecting;
              this.updateVisibility();
            }
          });
    this.intersectionObserver?.observe(canvas);
  }

  // ---- public API -------------------------------------------------------------------------------------------

  async load(bytes: ArrayBuffer): Promise<LoadedModel> {
    if (this.disposed) throw new ViewerError("superseded", "Disposed");
    const token = ++this.loadToken;
    this.ensureRenderer();
    this.loader ??= createLoader();
    const gltf = await parseModel(this.loader, bytes);
    if (this.disposed || token !== this.loadToken) {
      disposeObject(gltf.scene);
      throw new ViewerError("superseded", "A later load came first");
    }
    const root = gltf.scene;
    try {
      const contents = inspectScene(root);
      this.clearModel();
      this.failed = false;
      return this.show(root, contents);
    } catch (cause) {
      // nothing of a model that failed stays in the scene or on the GPU
      this.clearModel();
      this.scene.remove(root);
      disposeObject(root);
      if (cause instanceof ViewerError) throw cause;
      throw new ViewerError(
        "parse_failed",
        cause instanceof Error ? cause.message : "The model cannot be shown",
        cause,
      );
    }
  }

  /** Puts a model that passed `inspectScene` on the stage; throws, and leaves `clearModel` to the caller, when it cannot. */
  private show(root: Group, contents: ModelContents): LoadedModel {
    this.scene.add(root);
    root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(root);
    const centre = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    assertUsableSize(toVec3(size));
    if (![centre.x, centre.y, centre.z].every(Number.isFinite)) {
      throw new ViewerError("degenerate", "The model has no usable position");
    }

    const light = new DirectionalLight(0xffffff, 1.1);
    this.scene.add(light, light.target);
    const shadow = createShadow();
    if (shadow) {
      shadow.scale.set(size.x * 1.55, size.z * 1.45, 1);
      shadow.position.set(
        centre.x,
        box.min.y + size.length() * 0.001,
        centre.z,
      );
      this.scene.add(shadow);
    }

    const outlines = contents.triangles <= HEAVY_TRIANGLES;
    this.model = {
      root,
      entries: contents.meshes.map((mesh) => ({
        visual: createVisual(mesh, triangleCount(mesh)),
        part: null,
        dim: 0,
        emph: 0,
        fromDim: 0,
        fromEmph: 0,
        goalDim: 0,
        goalEmph: 0,
      })),
      named: contents.named,
      movers: [],
      centre,
      size: toVec3(size),
      outlines,
      triangles: contents.triangles,
      shadow,
      light,
    };
    this.resize();
    this.interacted = false;
    this.placeCamera();
    this.rebuildParts();
    this.requestRender();
    return {
      nodes: [...contents.named.keys()],
      triangles: contents.triangles,
      outlines,
    };
  }

  setParts(parts: ViewerParts): void {
    this.parts = parts;
    this.assigned = this.assignedNames();
    this.guarded(() => {
      this.rebuildParts();
      this.requestRender();
    });
  }

  setActive(part: ViewerPart | null): void {
    if (part === this.active) return;
    this.active = part;
    this.guarded(() => {
      this.applyGoals(true);
      this.requestRender();
    });
  }

  setTheme(theme: ViewerTheme): void {
    this.theme = theme;
    this.accent.set(theme.accent);
    this.guarded(() => {
      this.applyClearColor();
      const model = this.model;
      if (model) {
        for (const entry of model.entries) {
          showVisual(entry.visual, entry.dim, entry.emph, this.style(model));
        }
      }
      this.requestRender();
    });
  }

  highlightNode(name: string | null): void {
    if (name === this.highlight) return;
    this.highlight = name;
    this.guarded(() => {
      this.applyGoals(true);
      this.requestRender();
    });
  }

  onPick(callback: (node: string | null) => void): () => void {
    this.pickCallbacks.add(callback);
    return () => this.pickCallbacks.delete(callback);
  }

  onContextLost(callback: () => void): () => void {
    this.lostCallbacks.add(callback);
    return () => this.lostCallbacks.delete(callback);
  }

  onError(callback: (error: ViewerError) => void): () => void {
    this.errorCallbacks.add(callback);
    return () => this.errorCallbacks.delete(callback);
  }

  setTouchMode(mode: TouchMode): void {
    this.touchMode = mode;
    this.applyTouchMode();
  }

  resize(): void {
    const renderer = this.renderer;
    if (!renderer || this.disposed) return;
    const width = Math.round(this.canvas.clientWidth);
    const height = Math.round(this.canvas.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    if (
      width === this.width &&
      height === this.height &&
      ratio === this.ratio
    ) {
      return;
    }
    this.width = width;
    this.height = height;
    this.ratio = ratio;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.model) {
      if (this.interacted) this.updateLimits();
      else this.placeCamera();
    }
    this.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadToken += 1;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    // before the context is given up, which would be reported as a loss
    this.listeners.abort();
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    this.pickCallbacks.clear();
    this.lostCallbacks.clear();
    this.errorCallbacks.clear();
    const { controls, environment, renderer } = this;
    let lost = false;
    this.controls = null;
    this.environment = null;
    this.renderer = null;
    this.scene.environment = null;
    // every step runs, whatever an earlier one did: a failure may not keep the context from being given up
    runAll([
      () => {
        lost = renderer?.getContext().isContextLost() ?? false;
      },
      () => this.clearModel(),
      () => controls?.dispose(),
      () => environment?.dispose(),
      () => renderer?.dispose(),
      () => {
        // a context the device took away has nothing left to give up (three would warn that the extension is missing)
        if (renderer && !lost) renderer.forceContextLoss();
      },
    ]);
  }

  // ---- renderer and scene -----------------------------------------------------------------------------------

  private ensureRenderer(): WebGLRenderer {
    if (this.renderer) return this.renderer;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
      });
    } catch (cause) {
      throw new ViewerError("no_webgl", "WebGL is not available", cause);
    }
    this.renderer = renderer;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = NeutralToneMapping;
    renderer.toneMappingExposure = 1;
    this.applyClearColor();

    // Light that needs no file: a small studio as an environment map, and one soft key light per model.
    const room = new RoomEnvironment();
    const generator = new PMREMGenerator(renderer);
    this.environment = generator.fromScene(room, 0.04);
    this.scene.environment = this.environment.texture;
    room.dispose();
    generator.dispose();

    const controls = new OrbitControls(this.camera, this.canvas);
    controls.enableDamping = !this.reducedMotion();
    controls.dampingFactor = 0.09;
    controls.enablePan = false;
    controls.rotateSpeed = 0.8;
    controls.zoomSpeed = 0.8;
    controls.minPolarAngle = 0.2;
    // never under the ground
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    controls.cursorStyle = "grab";
    controls.addEventListener("start", () => {
      this.interacted = true;
      controls.enableDamping = !this.reducedMotion();
    });
    controls.addEventListener("change", () => this.requestRender());
    this.controls = controls;
    this.applyTouchMode();
    this.resize();
    return renderer;
  }

  private applyClearColor(): void {
    const renderer = this.renderer;
    if (!renderer) return;
    if (this.theme.background === null) renderer.setClearColor(0x000000, 0);
    else renderer.setClearColor(new Color(this.theme.background), 1);
  }

  private applyTouchMode(): void {
    // the controls claim every gesture; letting vertical swipes through keeps the page scrollable
    this.canvas.style.touchAction =
      this.touchMode === "free" ? "none" : "pan-y";
  }

  private placeCamera(): void {
    const { model, controls } = this;
    if (!model || !controls) return;
    const direction = threeQuarterDirection(model.size);
    const grow = Math.max(...model.size) * 0.12;
    const distance = fitDistance({
      size: model.size,
      direction,
      fovDeg: FOV_DEG,
      aspect: this.camera.aspect,
      grow,
    });
    this.camera.near = distance * 0.02;
    this.camera.far = distance * 40;
    this.camera.updateProjectionMatrix();
    controls.target.copy(model.centre);
    this.camera.position
      .copy(model.centre)
      .add(new Vector3(...direction).multiplyScalar(distance));
    const limits = zoomLimits(distance);
    controls.minDistance = limits.min;
    controls.maxDistance = limits.max;
    const reach = Math.max(...model.size) * 3;
    model.light.position
      .copy(model.centre)
      .add(new Vector3(0.5, 1, 0.8).multiplyScalar(reach));
    model.light.target.position.copy(model.centre);
    controls.update();
  }

  private updateLimits(): void {
    const { model, controls } = this;
    if (!model || !controls) return;
    const distance = fitDistance({
      size: model.size,
      direction: threeQuarterDirection(model.size),
      fovDeg: FOV_DEG,
      aspect: this.camera.aspect,
      grow: Math.max(...model.size) * 0.12,
    });
    const limits = zoomLimits(distance);
    controls.minDistance = limits.min;
    controls.maxDistance = limits.max;
  }

  private clearModel(): void {
    const model = this.model;
    if (!model) return;
    this.model = null;
    this.transition = null;
    runAll([
      () => this.scene.remove(model.root, model.light, model.light.target),
      () => {
        if (!model.shadow) return;
        this.scene.remove(model.shadow);
        const material = model.shadow.material as MeshBasicMaterial;
        runAll([
          () => material.map?.dispose(),
          () => material.dispose(),
          () => model.shadow?.geometry.dispose(),
        ]);
      },
      () => model.light.dispose(),
      ...model.entries.map((entry) => () => disposeVisual(entry.visual)),
      () => disposeObject(model.root),
    ]);
  }

  /**
   * Runs an update of the shown model. A failure (a material that cannot be cloned, a node that cannot move) is
   * reported through `onError` once and stops the drawing: the model is put back as the file had it, and half an
   * update is never what stays on the screen.
   */
  private guarded(update: () => void): void {
    if (this.failed || this.disposed) return;
    try {
      update();
    } catch (cause) {
      this.fail(cause);
    }
  }

  private fail(cause: unknown): void {
    if (this.failed) return;
    this.failed = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.transition = null;
    const model = this.model;
    if (model) {
      runAll([
        ...model.movers.map(
          (mover) => () => mover.node.position.copy(mover.rest),
        ),
        ...model.entries.map((entry) => () => {
          entry.visual.mesh.material = entry.visual.original;
        }),
      ]);
    }
    const error =
      cause instanceof ViewerError
        ? cause
        : new ViewerError(
            "parse_failed",
            cause instanceof Error
              ? cause.message
              : "The model cannot be shown",
            cause,
          );
    for (const callback of [...this.errorCallbacks]) callback(error);
  }

  // ---- parts ------------------------------------------------------------------------------------------------

  private assignedNames(): Set<string> {
    return new Set(VIEWER_PARTS.flatMap((part) => this.parts[part]));
  }

  /** Works out again which node and mesh belongs to which part; everything goes back to rest first. */
  private rebuildParts(): void {
    const model = this.model;
    if (!model) return;

    for (const mover of model.movers) mover.node.position.copy(mover.rest);
    model.root.updateMatrixWorld(true);
    model.movers = [];

    const partOfName = new Map<string, ViewerPart>();
    for (const part of VIEWER_PARTS) {
      for (const name of this.parts[part]) {
        if (!partOfName.has(name)) partOfName.set(name, part);
      }
    }
    const owners = new Map<Object3D, ViewerPart>();
    for (const [name, nodes] of model.named) {
      const part = partOfName.get(name);
      if (part) for (const node of nodes) owners.set(node, part);
    }

    for (const entry of model.entries) {
      entry.part = null;
      for (
        let node: Object3D | null = entry.visual.mesh;
        node;
        node = node.parent
      ) {
        const part = owners.get(node);
        if (part) {
          entry.part = part;
          break;
        }
      }
    }

    // the roofline is the top of everything that is no accessory
    let roofY: number | undefined;
    const meshBox = new Box3();
    for (const entry of model.entries) {
      if (entry.part === "accessories") continue;
      meshBox.setFromObject(entry.visual.mesh);
      if (!meshBox.isEmpty())
        roofY = Math.max(roofY ?? -Infinity, meshBox.max.y);
    }

    const nodeBox = new Box3();
    for (const [node, part] of owners) {
      // a node inside another one of the same part moves with it
      let covered = false;
      for (let up = node.parent; up; up = up.parent) {
        if (owners.get(up) === part) {
          covered = true;
          break;
        }
      }
      if (covered) continue;
      nodeBox.setFromObject(node);
      const centre = nodeBox.isEmpty()
        ? node.getWorldPosition(new Vector3())
        : nodeBox.getCenter(new Vector3());
      const offset = explodeOffset(
        { centre: toVec3(model.centre), size: model.size, roofY },
        { part, centre: toVec3(centre) },
      );
      // the same step in the node's parent's space
      const inverse = new Matrix4().copy(node.parent!.matrixWorld).invert();
      const local = new Vector3(...offset)
        .applyMatrix4(inverse)
        .sub(new Vector3().applyMatrix4(inverse));
      model.movers.push({
        node,
        part,
        rest: node.position.clone(),
        local,
        amount: 0,
        from: 0,
        goal: 0,
      });
    }

    for (const entry of model.entries) {
      entry.dim = entry.emph = entry.fromDim = entry.fromEmph = 0;
      showVisual(entry.visual, 0, 0, this.style(model));
    }
    this.applyGoals(false);
  }

  private style(model: Model) {
    return { accent: this.accent, outlines: model.outlines };
  }

  /** Decides what each node and mesh has to become, and starts the transition there (or jumps for instant). */
  private applyGoals(animate: boolean): void {
    const model = this.model;
    if (!model) return;
    const focus = this.highlight ? model.named.get(this.highlight) : undefined;
    const focusSet = focus && focus.length > 0 ? new Set(focus) : null;
    const activePart =
      !focusSet &&
      this.active &&
      model.movers.some((mover) => mover.part === this.active)
        ? this.active
        : null;

    let any = false;
    for (const entry of model.entries) {
      let stands = false;
      if (focusSet) {
        for (
          let node: Object3D | null = entry.visual.mesh;
          node && !stands;
          node = node.parent
        ) {
          stands = focusSet.has(node);
        }
      } else {
        stands = activePart !== null && entry.part === activePart;
      }
      entry.goalEmph = stands ? 1 : 0;
      any ||= stands;
    }
    for (const entry of model.entries) {
      entry.goalDim = any && entry.goalEmph === 0 ? 1 : 0;
      entry.fromDim = entry.dim;
      entry.fromEmph = entry.emph;
    }
    for (const mover of model.movers) {
      mover.goal = activePart !== null && mover.part === activePart ? 1 : 0;
      mover.from = mover.amount;
    }

    if (!animate || this.reducedMotion()) {
      this.transition = null;
      this.step(model, 1);
    } else {
      this.transition = { start: performance.now(), duration: TRANSITION_MS };
    }
  }

  /** Puts everything `progress` (0..1) of the way from where the transition started to where it goes. */
  private step(model: Model, progress: number): void {
    const style = this.style(model);
    for (const entry of model.entries) {
      const dim = eased(entry.fromDim, entry.goalDim, progress);
      const emph = eased(entry.fromEmph, entry.goalEmph, progress);
      if (dim !== entry.dim || emph !== entry.emph) {
        entry.dim = dim;
        entry.emph = emph;
        showVisual(entry.visual, dim, emph, style);
      }
    }
    for (const mover of model.movers) {
      mover.amount = eased(mover.from, mover.goal, progress);
      mover.node.position
        .copy(mover.rest)
        .addScaledVector(mover.local, mover.amount);
    }
  }

  // ---- drawing ----------------------------------------------------------------------------------------------

  private requestRender(): void {
    if (
      this.frame !== 0 ||
      this.disposed ||
      this.lost ||
      this.failed ||
      !this.visible ||
      !this.renderer
    ) {
      return;
    }
    this.frame = requestAnimationFrame(() => this.tick());
  }

  private tick(): void {
    this.frame = 0;
    const { renderer, model } = this;
    if (!renderer || !model || this.disposed || this.lost || !this.visible) {
      return;
    }
    if (this.failed) return;
    let moved: boolean;
    let running = false;
    try {
      moved = this.controls?.update() ?? false;
      if (this.transition) {
        const progress = transitionProgress(
          performance.now() - this.transition.start,
          this.transition.duration,
        );
        this.step(model, progress);
        running = progress < 1;
        if (!running) this.transition = null;
      }
      if (this.width > 0 && this.height > 0) {
        renderer.render(this.scene, this.camera);
      }
    } catch (cause) {
      this.fail(cause);
      return;
    }
    if (moved || running) this.requestRender();
  }

  /** Pauses while the tab is hidden or the canvas is off the screen, and picks up again when it is back. */
  private updateVisibility(): void {
    const visible = this.inView && !document.hidden;
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) this.requestRender();
  }

  private handleContextLost(): void {
    if (this.lost || this.disposed) return;
    this.lost = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    for (const callback of [...this.lostCallbacks]) callback();
  }

  // ---- picking ----------------------------------------------------------------------------------------------

  private sample(event: PointerEvent): PointerSample {
    return {
      x: event.clientX,
      y: event.clientY,
      time: performance.now(),
      pointerType: event.pointerType,
    };
  }

  private onDown(event: PointerEvent): void {
    this.engaged = true;
    this.pressed.add(event.pointerId);
    if (this.pressed.size === 1) {
      this.down = this.sample(event);
      this.gesture = false;
    } else {
      // a second finger: this is a pinch, not a tap
      this.gesture = true;
    }
  }

  private onUp(event: PointerEvent): void {
    const down = this.down;
    const single = !this.gesture;
    this.pressed.delete(event.pointerId);
    if (this.pressed.size === 0) {
      this.down = null;
      this.gesture = false;
    }
    if (!down || !single) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (isTap(down, this.sample(event))) {
      this.pick(event.clientX, event.clientY);
    }
  }

  private onCancel(event: PointerEvent): void {
    this.pressed.delete(event.pointerId);
    if (this.pressed.size === 0) {
      this.down = null;
      this.gesture = false;
    }
  }

  private pick(clientX: number, clientY: number): void {
    const model = this.model;
    if (!model || this.pickCallbacks.size === 0) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const pointer = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    this.raycaster.setFromCamera(pointer, this.camera);
    const hit = this.raycaster
      .intersectObjects(
        model.entries.map((entry) => entry.visual.mesh),
        false,
      )
      .find((candidate) => candidate.object.visible);
    let node: string | null = null;
    if (hit) {
      const chain: (string | null)[] = [];
      for (let o: Object3D | null = hit.object; o; o = o.parent) {
        chain.push(nodeName(o));
      }
      node = resolvePick(chain, this.assigned);
    }
    for (const callback of [...this.pickCallbacks]) callback(node);
  }
}

/** A viewer on a canvas. The WebGL renderer is made by the first `load`, which is where `no_webgl` shows. */
export function createCarViewer(
  canvas: HTMLCanvasElement,
  options: CarViewerOptions,
): CarViewer {
  return new Viewer(canvas, options);
}
