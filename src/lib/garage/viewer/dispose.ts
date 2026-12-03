import {
  Texture,
  type BufferGeometry,
  type Material,
  type Mesh,
  type Object3D,
} from "three";

/**
 * Runs every step, whatever the others do, logs what failed (the kind of error only, never its text: it may quote
 * the file) and gives it back. Freeing a viewer is made of steps that must not skip each other: one that throws may
 * not keep the renderer from giving up its context.
 */
export function runAll(steps: readonly (() => void)[]): unknown[] {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      step();
    } catch (cause) {
      failures.push(cause);
      console.error(
        JSON.stringify({
          event: "viewer.dispose_failed",
          name: cause instanceof Error ? cause.name : "NonError",
        }),
      );
    }
  }
  return failures;
}

/** Frees a material and the textures it holds (not for a clone, whose textures belong to the original). */
export function disposeMaterial(
  material: Material,
  textures = true,
): unknown[] {
  const steps: (() => void)[] = [];
  if (textures) {
    // own properties only, and only real textures: `userData` holds what a file's `extras` say, whatever that is
    for (const [key, value] of Object.entries(material)) {
      if (key !== "userData" && value instanceof Texture) {
        steps.push(() => value.dispose());
      }
    }
  }
  steps.push(() => material.dispose());
  return runAll(steps);
}

/** Frees the geometries, materials and textures of everything below `root`; gives back what failed. */
export function disposeObject(root: Object3D): unknown[] {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  root.traverse((object) => {
    const mesh = object as Partial<Mesh>;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const material = mesh.material;
    if (Array.isArray(material))
      material.forEach((item) => materials.add(item));
    else if (material) materials.add(material);
  });
  return [
    ...runAll([...geometries].map((geometry) => () => geometry.dispose())),
    ...[...materials].flatMap((material) => disposeMaterial(material)),
  ];
}
