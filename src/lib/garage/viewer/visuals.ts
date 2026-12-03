import {
  Color,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  type Material,
  type Mesh,
} from "three";
import { disposeMaterial } from "./dispose";

/** How much of a dimmed mesh is still there: its opacity times this at full dimming. */
export const GHOST_OPACITY = 0.14;
/** How much stronger a node that stands out glows (emissive intensity, or the share of the accent in its colour). */
export const TINT_STRENGTH = 0.32;
/** Below this many triangles in one mesh its edges are drawn as the outline. */
export const OUTLINE_MESH_TRIANGLES = 80_000;
/** The angle in degrees from which two faces make an edge of the outline. */
const EDGE_THRESHOLD_DEG = 30;
const EPSILON = 0.002;

interface Variant {
  material: Material;
  opacity: number;
  depthWrite: boolean;
  emissiveIntensity: number;
  color: Color | null;
}

/**
 * What a mesh shows. The original materials stay untouched and restored exactly: a dimmed mesh swaps to clones
 * made once (`ghost`: transparent), one that stands out to others (`lit`: tinted, with an outline of its edges).
 */
export interface MeshVisual {
  mesh: Mesh;
  original: Material | Material[];
  ghost: Variant[] | null;
  lit: Variant[] | null;
  edges: LineSegments | null;
  triangles: number;
}

export interface VisualStyle {
  accent: Color;
  /** Draw the outline of what stands out. */
  outlines: boolean;
}

export function createVisual(mesh: Mesh, triangles: number): MeshVisual {
  return {
    mesh,
    original: mesh.material,
    ghost: null,
    lit: null,
    edges: null,
    triangles,
  };
}

type Tintable = Material & { emissive?: Color; emissiveIntensity?: number };

function makeVariants(
  original: Material | Material[],
  kind: "ghost" | "lit",
): Variant[] {
  const list = Array.isArray(original) ? original : [original];
  return list.map((source) => {
    const material = source.clone() as Tintable;
    const base: Variant = {
      material,
      opacity: source.opacity,
      depthWrite: source.depthWrite,
      emissiveIntensity: (source as Tintable).emissiveIntensity ?? 0,
      color: (source as { color?: Color }).color?.clone() ?? null,
    };
    if (kind === "ghost") {
      material.transparent = true;
      material.depthWrite = false;
    } else {
      // the outline's lines draw on the surface they follow
      material.polygonOffset = true;
      material.polygonOffsetFactor = 1;
      material.polygonOffsetUnits = 1;
    }
    return base;
  });
}

const apply = (visual: MeshVisual, variants: Variant[]) => {
  visual.mesh.material = Array.isArray(visual.original)
    ? variants.map((variant) => variant.material)
    : variants[0]!.material;
};

function outlineOf(visual: MeshVisual): LineSegments | null {
  if (visual.edges) return visual.edges;
  const flags = visual.mesh as {
    isSkinnedMesh?: boolean;
    isInstancedMesh?: boolean;
  };
  if (
    flags.isSkinnedMesh ||
    flags.isInstancedMesh ||
    visual.triangles > OUTLINE_MESH_TRIANGLES
  ) {
    return null;
  }
  const edges = new LineSegments(
    new EdgesGeometry(visual.mesh.geometry, EDGE_THRESHOLD_DEG),
    new LineBasicMaterial({
      transparent: true,
      opacity: 0,
      toneMapped: false,
    }),
  );
  // never picked and never part of the box of the node
  edges.raycast = () => undefined;
  visual.mesh.add(edges);
  visual.edges = edges;
  return edges;
}

/**
 * Shows a mesh with `dim` (0..1: how much it fades into the background) and `emph` (0..1: how much it stands out).
 * Both zero puts the original materials back.
 */
export function showVisual(
  visual: MeshVisual,
  dim: number,
  emph: number,
  style: VisualStyle,
): void {
  if (dim > EPSILON) {
    visual.ghost ??= makeVariants(visual.original, "ghost");
    for (const variant of visual.ghost) {
      variant.material.opacity =
        variant.opacity * (1 - (1 - GHOST_OPACITY) * dim);
    }
    apply(visual, visual.ghost);
    if (visual.edges) visual.edges.visible = false;
    return;
  }
  if (emph > EPSILON) {
    visual.lit ??= makeVariants(visual.original, "lit");
    for (const variant of visual.lit) {
      const material = variant.material as Tintable;
      if (material.emissive) {
        material.emissive.copy(style.accent);
        material.emissiveIntensity =
          variant.emissiveIntensity + TINT_STRENGTH * emph;
      } else if (variant.color) {
        (material as unknown as { color: Color }).color
          .copy(variant.color)
          .lerp(style.accent, TINT_STRENGTH * emph);
      }
    }
    apply(visual, visual.lit);
    const edges = style.outlines ? outlineOf(visual) : null;
    if (edges) {
      edges.visible = true;
      (edges.material as LineBasicMaterial).color.copy(style.accent);
      (edges.material as LineBasicMaterial).opacity = Math.min(1, emph);
    }
    return;
  }
  visual.mesh.material = visual.original;
  if (visual.edges) visual.edges.visible = false;
}

/** Frees what the visual made: the clones (their textures stay with the originals) and the outline. */
export function disposeVisual(visual: MeshVisual): void {
  for (const variant of [...(visual.ghost ?? []), ...(visual.lit ?? [])]) {
    disposeMaterial(variant.material, false);
  }
  if (visual.edges) {
    visual.edges.geometry.dispose();
    (visual.edges.material as Material).dispose();
    visual.edges.removeFromParent();
  }
  visual.ghost = null;
  visual.lit = null;
  visual.edges = null;
  visual.mesh.material = visual.original;
}
