import {
  BufferGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Texture,
} from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disposeMaterial, disposeObject, runAll } from "./dispose";

afterEach(() => vi.restoreAllMocks());

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

describe("disposeMaterial", () => {
  it("frees the material and the textures it holds", () => {
    const map = new Texture();
    const normal = new Texture();
    const material = new MeshStandardMaterial({ map, normalMap: normal });
    const spies = [map, normal, material].map((o) => vi.spyOn(o, "dispose"));
    expect(disposeMaterial(material)).toEqual([]);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it("leaves the textures of a clone to the original", () => {
    const map = new Texture();
    const material = new MeshStandardMaterial({ map });
    const textureSpy = vi.spyOn(map, "dispose");
    const materialSpy = vi.spyOn(material, "dispose");
    disposeMaterial(material, false);
    expect(textureSpy).not.toHaveBeenCalled();
    expect(materialSpy).toHaveBeenCalledTimes(1);
  });

  it("is not fooled by `extras` that say they are a texture", () => {
    const map = new Texture();
    const material = new MeshStandardMaterial({ map });
    material.userData = { isTexture: 1, nested: { isTexture: true } };
    const spy = vi.spyOn(map, "dispose");
    const own = vi.spyOn(material, "dispose");
    expect(() => disposeMaterial(material)).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("is not fooled by a property that only looks like a texture", () => {
    const material = new MeshStandardMaterial();
    (material as unknown as Record<string, unknown>).fake = {
      isTexture: true,
    };
    expect(disposeMaterial(material)).toEqual([]);
  });

  it("frees the material even when a texture fails, and says so", () => {
    const log = quiet();
    const map = new Texture();
    vi.spyOn(map, "dispose").mockImplementation(() => {
      throw new Error("texture");
    });
    const material = new MeshStandardMaterial({ map });
    const own = vi.spyOn(material, "dispose");
    expect(disposeMaterial(material)).toHaveLength(1);
    expect(own).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    // the name of the error, never its text
    expect(String(log.mock.calls[0]![0])).not.toContain('texture"');
  });
});

describe("disposeObject", () => {
  it("frees every geometry and material below the root once", () => {
    const geometry = new BufferGeometry();
    const material = new MeshStandardMaterial({ map: new Texture() });
    const root = new Group();
    root.add(new Mesh(geometry, material), new Mesh(geometry, [material]));
    const g = vi.spyOn(geometry, "dispose");
    const m = vi.spyOn(material, "dispose");
    disposeObject(root);
    expect(g).toHaveBeenCalledTimes(1);
    expect(m).toHaveBeenCalledTimes(1);
  });

  it("does not stop at a geometry that fails", () => {
    quiet();
    const bad = new BufferGeometry();
    vi.spyOn(bad, "dispose").mockImplementation(() => {
      throw new Error("x");
    });
    const material = new MeshStandardMaterial();
    const root = new Group();
    root.add(new Mesh(bad, material));
    const m = vi.spyOn(material, "dispose");
    expect(disposeObject(root)).toHaveLength(1);
    expect(m).toHaveBeenCalledTimes(1);
  });
});

describe("runAll", () => {
  it("runs every step in order even when some throw, and gives back what failed", () => {
    quiet();
    const order: number[] = [];
    const failures = runAll([
      () => order.push(1),
      () => {
        throw new Error("a");
      },
      () => order.push(3),
      () => {
        throw "not an error";
      },
      () => order.push(5),
    ]);
    expect(order).toEqual([1, 3, 5]);
    expect(failures).toHaveLength(2);
  });
});
