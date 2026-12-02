import { TextureLoader, type Group, type Mesh, type Object3D } from "three";
import {
  GLTFLoader,
  type GLTF,
} from "three/examples/jsm/loaders/GLTFLoader.js";
import { disposeObject } from "./dispose";
import { cutName, nodeName } from "./names";
import { ViewerError } from "./types";

/** The name of the plugin that makes the loader read textures with image elements. */
export const IMAGE_ELEMENT_TEXTURES = "HAUSWART_image_element_textures";

/**
 * A glTF loader whose textures are decoded by `<img>` elements from `blob:` addresses. The loader prefers
 * `ImageBitmapLoader` where the browser has it, which reads the address with `fetch`, and the page's
 * content security policy (`connect-src 'self'`) refuses `fetch` of a `blob:` address while `img-src` allows
 * `blob:`. Setting `parser.textureLoader` is how the loader's own extensions (WebP, AVIF) pick theirs.
 */
export function createLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.register((parser) => {
    parser.textureLoader = new TextureLoader(parser.options.manager);
    return { name: IMAGE_ELEMENT_TEXTURES };
  });
  return loader;
}

/**
 * The most triangles and vertices a model may have, instances counted (a node that shows a mesh again draws it
 * again). A file of 25 MB cannot hold more than a few million of either, but a few thousand nodes that share one
 * mesh can ask for billions: the model is refused before anything is measured or drawn.
 */
export const MAX_TRIANGLES = 4_000_000;
export const MAX_VERTICES = 4_000_000;

/**
 * Cuts the loaded scene down to what the viewer reads, right after the load, so nothing a file wrote into `extras`
 * survives into later code (`Material.clone` copies `userData` through JSON, and a nest deep enough throws). Every
 * object keeps `userData.name` only, and that is the name of its node in the glTF JSON (found through the loader's
 * `associations`: three.js applies a node's `extras` after its name, so `extras: {name}` would replace it). Materials
 * and geometries keep no `userData`.
 */
export function sanitizeScene(gltf: GLTF): void {
  const definitions: unknown = gltf.parser?.json?.nodes;
  const associations = gltf.parser?.associations;
  gltf.scene.traverse((object) => {
    const index = (associations?.get(object) as { nodes?: unknown } | undefined)
      ?.nodes;
    const definition =
      Array.isArray(definitions) && typeof index === "number"
        ? (definitions[index] as { name?: unknown } | null | undefined)
        : undefined;
    const name = definition?.name;
    object.userData = typeof name === "string" ? { name } : {};
    const mesh = object as Partial<Mesh>;
    if (mesh.geometry) mesh.geometry.userData = {};
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : [];
    for (const material of materials) material.userData = {};
  });
}

/** Reads a binary glTF and cuts its `userData` down (`sanitizeScene`); every failure is a `parse_failed`. */
export async function parseModel(
  loader: GLTFLoader,
  bytes: ArrayBuffer,
): Promise<GLTF> {
  let gltf: GLTF | null = null;
  try {
    gltf = await loader.parseAsync(bytes, "");
    sanitizeScene(gltf);
    return gltf;
  } catch (cause) {
    if (gltf) disposeObject(gltf.scene);
    throw new ViewerError(
      "parse_failed",
      cause instanceof Error ? cause.message : "The model cannot be read",
      cause,
    );
  }
}

export interface ModelContents {
  meshes: Mesh[];
  /** The objects of the model by their file name (a name can be on more than one). */
  named: Map<string, Object3D[]>;
  triangles: number;
  vertices: number;
}

/** How often a mesh is drawn: its instances. */
function drawn(mesh: Mesh): number {
  const instances = (mesh as { count?: number }).count;
  return (mesh as { isInstancedMesh?: boolean }).isInstancedMesh && instances
    ? instances
    : 1;
}

/** The triangles a mesh draws. */
export function triangleCount(mesh: Mesh): number {
  const geometry = mesh.geometry;
  const count =
    geometry.index?.count ?? geometry.attributes.position?.count ?? 0;
  return Math.floor(count / 3) * drawn(mesh);
}

/** The vertices a mesh draws. */
export function vertexCount(mesh: Mesh): number {
  return (mesh.geometry.attributes.position?.count ?? 0) * drawn(mesh);
}

/**
 * Takes what a loaded scene holds that the viewer draws: the meshes and the named nodes. The lights and cameras of
 * the file are removed (the viewer lights the car itself), and what hangs below one stays, where it was in the world.
 * A scene without a mesh is `no_meshes`, one over the budget `too_heavy`; both are freed.
 */
export function inspectScene(
  root: Group,
  budget: { triangles: number; vertices: number } = {
    triangles: MAX_TRIANGLES,
    vertices: MAX_VERTICES,
  },
): ModelContents {
  root.updateMatrixWorld(true);
  const foreign: Object3D[] = [];
  root.traverse((object) => {
    const flags = object as { isLight?: boolean; isCamera?: boolean };
    if (flags.isLight || flags.isCamera) foreign.push(object);
  });
  // parents come before their children: a child that is foreign too moves up and is taken in its turn
  for (const object of foreign) {
    const parent = object.parent;
    if (!parent) continue;
    for (const child of [...object.children]) parent.attach(child);
    object.removeFromParent();
  }

  const meshes: Mesh[] = [];
  const named = new Map<string, Object3D[]>();
  let triangles = 0;
  let vertices = 0;
  root.traverse((object) => {
    if (object !== root) {
      const name = nodeName(object);
      if (name !== null) {
        const list = named.get(name);
        if (list) list.push(object);
        else named.set(name, [object]);
      }
    }
    if ((object as { isMesh?: boolean }).isMesh) {
      const mesh = object as Mesh;
      meshes.push(mesh);
      triangles += triangleCount(mesh);
      vertices += vertexCount(mesh);
    }
  });

  if (meshes.length === 0) {
    disposeObject(root);
    throw new ViewerError("no_meshes", "The model has nothing to draw");
  }
  if (triangles > budget.triangles || vertices > budget.vertices) {
    disposeObject(root);
    throw new ViewerError(
      "too_heavy",
      "The model has more triangles or vertices than the viewer draws",
    );
  }
  return { meshes, named, triangles, vertices };
}

export { cutName };
