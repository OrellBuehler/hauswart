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

/** Reads a binary glTF; every failure is a `parse_failed`. */
export async function parseModel(
  loader: GLTFLoader,
  bytes: ArrayBuffer,
): Promise<GLTF> {
  try {
    return await loader.parseAsync(bytes, "");
  } catch (cause) {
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
}

/** The triangles a mesh draws. */
export function triangleCount(mesh: Mesh): number {
  const geometry = mesh.geometry;
  const count =
    geometry.index?.count ?? geometry.attributes.position?.count ?? 0;
  const instances = (mesh as { count?: number }).count;
  return (
    Math.floor(count / 3) *
    ((mesh as { isInstancedMesh?: boolean }).isInstancedMesh && instances
      ? instances
      : 1)
  );
}

/**
 * Takes what a loaded scene holds that the viewer draws: the meshes (lights and cameras of the file are removed, the
 * viewer lights the car itself) and the named nodes. A scene without a mesh is `no_meshes` and is freed.
 */
export function inspectScene(root: Group): ModelContents {
  const meshes: Mesh[] = [];
  const named = new Map<string, Object3D[]>();
  const foreign: Object3D[] = [];
  let triangles = 0;

  root.traverse((object) => {
    const flags = object as { isLight?: boolean; isCamera?: boolean };
    if (flags.isLight || flags.isCamera) {
      foreign.push(object);
      return;
    }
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
    }
  });
  foreign.forEach((object) => object.removeFromParent());

  if (meshes.length === 0) {
    disposeObject(root);
    throw new ViewerError("no_meshes", "The model has nothing to draw");
  }
  return { meshes, named, triangles };
}

export { cutName };
