import type { BufferGeometry, Material, Mesh, Object3D, Texture } from "three";

const isTexture = (value: unknown): value is Texture =>
  typeof value === "object" && value !== null && "isTexture" in value;

/** Frees a material and the textures it holds (not for a clone, whose textures belong to the original). */
export function disposeMaterial(material: Material, textures = true): void {
  if (textures) {
    for (const value of Object.values(material)) {
      if (isTexture(value)) value.dispose();
    }
  }
  material.dispose();
}

/** Frees the geometries, materials and textures of everything below `root`. */
export function disposeObject(root: Object3D): void {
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
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => disposeMaterial(material));
}
