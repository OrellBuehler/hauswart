import {
  BoxGeometry,
  Group,
  Light,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PointLight,
  Vector3,
} from "three";
import { describe, expect, it } from "vitest";
import {
  glbBytes,
  sampleGlb,
  sampleModelBin,
  sampleModelJson,
} from "#lib/testing/fixtures/glb.ts";
import {
  createLoader,
  inspectScene,
  parseModel,
  sanitizeScene,
} from "./load-model";
import { isViewerError } from "./types";

const buffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;

const load = (bytes: Uint8Array) => parseModel(createLoader(), buffer(bytes));

const withJson = (edit: (json: Record<string, unknown>) => void) => {
  const json = sampleModelJson();
  edit(json);
  return glbBytes(json, sampleModelBin());
};

const code = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    return isViewerError(err) ? err.code : String(err);
  }
  return null;
};

describe("the names of the nodes", () => {
  it("come from the nodes of the file, with spaces and dots as written", async () => {
    const gltf = await load(sampleGlb(["Wheel FL.01", "Body", "Rad/links"]));
    const contents = inspectScene(gltf.scene);
    expect([...contents.named.keys()]).toEqual([
      "Wheel FL.01",
      "Body",
      "Rad/links",
    ]);
  });

  it("are not replaced by an `extras.name` (three.js applies extras after the name)", async () => {
    const gltf = await load(
      withJson((json) => {
        json.nodes = [
          { name: "Body", mesh: 0, extras: { name: "Imposter" } },
          { name: "Wheel", mesh: 0 },
        ];
        json.scenes = [{ nodes: [0, 1] }];
      }),
    );
    expect([...inspectScene(gltf.scene).named.keys()]).toEqual([
      "Body",
      "Wheel",
    ]);
  });

  it("are not taken from extras of a node that has no name", async () => {
    const gltf = await load(
      withJson((json) => {
        json.nodes = [
          { mesh: 0, extras: { name: "Imposter" } },
          { name: "  ", mesh: 0 },
          { name: "Wheel", mesh: 0 },
        ];
        json.scenes = [{ nodes: [0, 1, 2] }];
      }),
    );
    expect([...inspectScene(gltf.scene).named.keys()]).toEqual(["Wheel"]);
  });

  it("are found on a node that shows a mesh shared with another node", async () => {
    const gltf = await load(
      withJson((json) => {
        json.nodes = [
          { name: "A", mesh: 0 },
          { name: "B", mesh: 0 },
        ];
        json.scenes = [{ nodes: [0, 1] }];
      }),
    );
    expect([...inspectScene(gltf.scene).named.keys()]).toEqual(["A", "B"]);
  });
});

describe("what a file's extras leave behind", () => {
  it("is nothing but the node's name: userData of nodes, meshes, materials and geometries is cut down", async () => {
    const gltf = await load(
      withJson((json) => {
        json.nodes = [
          { name: "Body", mesh: 0, extras: { secret: 1, isTexture: 1 } },
        ];
        json.scenes = [{ nodes: [0] }];
        json.materials = [{ extras: { isTexture: 1, a: { b: 1 } } }];
        json.meshes = [
          {
            extras: { m: 1 },
            primitives: [
              { attributes: { POSITION: 0 }, material: 0, extras: { p: 1 } },
            ],
          },
        ];
      }),
    );
    gltf.scene.traverse((object) => {
      const keys = Object.keys(object.userData);
      expect(keys.every((key) => key === "name")).toBe(true);
      const mesh = object as Mesh;
      if (mesh.isMesh) {
        expect(mesh.geometry.userData).toEqual({});
        expect(mesh.material).toBeInstanceOf(MeshStandardMaterial);
        expect((mesh.material as MeshStandardMaterial).userData).toEqual({});
      }
    });
  });

  it("lets a material be cloned however deep the extras were nested", async () => {
    let nest: unknown = 1;
    for (let i = 0; i < 20_000; i += 1) nest = { n: nest };
    const text = JSON.stringify(sampleModelJson(["Body"])).replace(
      '"meshes":',
      `"materials":[{"extras":${JSON.stringify(nest)}}],"meshes":`,
    );
    let gltf;
    try {
      gltf = await load(glbBytes(text, sampleModelBin()));
    } catch (err) {
      // a runtime that cannot parse JSON this deep refuses the file; nothing survives to be cloned then
      expect(isViewerError(err)).toBe(true);
      return;
    }
    const mesh = gltf.scene.getObjectByProperty("isMesh", true) as Mesh;
    expect(() => (mesh.material as MeshStandardMaterial).clone()).not.toThrow();
  });

  it("is applied to any scene by sanitizeScene, a name from the JSON or none", () => {
    const root = new Group();
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    mesh.userData = { name: "Imposter", x: { y: 1 } };
    mesh.material.userData = { deep: 1 };
    root.add(mesh);
    sanitizeScene({
      scene: root,
      parser: {
        json: { nodes: [{ name: "Real" }] },
        associations: new Map([[mesh, { nodes: 0 }]]),
      },
    } as never);
    expect(mesh.userData).toEqual({ name: "Real" });
    expect((mesh.material as MeshStandardMaterial).userData).toEqual({});
    expect(root.userData).toEqual({});
  });

  it("is a parse failure, not a crash, for a name that is no text", () => {
    const root = new Group();
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    root.add(mesh);
    sanitizeScene({
      scene: root,
      parser: {
        json: { nodes: [{ name: 5 }] },
        associations: new Map([[mesh, { nodes: 0 }]]),
      },
    } as never);
    expect(mesh.userData).toEqual({});
  });
});

describe("inspectScene", () => {
  it("counts triangles and vertices of what is drawn", async () => {
    const gltf = await load(sampleGlb(["A", "B", "C"]));
    const contents = inspectScene(gltf.scene);
    expect(contents.meshes).toHaveLength(3);
    expect(contents.triangles).toBe(3);
    expect(contents.vertices).toBe(9);
  });

  it("refuses a model over the budget, and frees it", async () => {
    const gltf = await load(sampleGlb(["A", "B", "C"]));
    expect(
      code(() => inspectScene(gltf.scene, { triangles: 2, vertices: 100 })),
    ).toBe("too_heavy");
    const again = await load(sampleGlb(["A", "B", "C"]));
    expect(
      code(() => inspectScene(again.scene, { triangles: 100, vertices: 8 })),
    ).toBe("too_heavy");
    const exact = await load(sampleGlb(["A", "B", "C"]));
    expect(
      code(() => inspectScene(exact.scene, { triangles: 3, vertices: 9 })),
    ).toBeNull();
  });

  it("counts a mesh again for every node that shows it", async () => {
    const gltf = await load(
      sampleGlb(Array.from({ length: 50 }, (_, i) => `n${i}`)),
    );
    expect(inspectScene(gltf.scene).triangles).toBe(50);
  });

  it("has no_meshes for a scene of nothing", async () => {
    const gltf = await load(
      withJson((json) => {
        json.nodes = [{ name: "Empty" }];
        json.scenes = [{ nodes: [0] }];
      }),
    );
    expect(code(() => inspectScene(gltf.scene))).toBe("no_meshes");
  });

  it("keeps what hangs below a light or a camera, where it stands, and counts it", () => {
    const root = new Group();
    const light = new PointLight();
    light.position.set(5, 0, 0);
    light.scale.set(2, 2, 2);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 3, 0);
    const car = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    car.userData = { name: "Body" };
    car.position.set(1, 1, 1);
    light.add(car);
    const wheel = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    wheel.userData = { name: "Wheel" };
    camera.add(wheel);
    light.add(camera);
    root.add(light);
    root.updateMatrixWorld(true);
    const before = [car, wheel].map((o) => o.getWorldPosition(new Vector3()));

    const contents = inspectScene(root);
    expect(contents.meshes).toHaveLength(2);
    expect([...contents.named.keys()].sort()).toEqual(["Body", "Wheel"]);
    expect(light.parent).toBeNull();
    expect(camera.parent).toBeNull();
    root.updateMatrixWorld(true);
    const after = [car, wheel].map((o) => o.getWorldPosition(new Vector3()));
    for (const i of [0, 1])
      expect(after[i]!.distanceTo(before[i]!)).toBeLessThan(1e-9);
    let lights = 0;
    root.traverse((o) => {
      if ((o as Light).isLight) lights += 1;
    });
    expect(lights).toBe(0);
  });

  it("has no_meshes when only a light was in the scene", () => {
    const root = new Group();
    root.add(new PointLight());
    expect(code(() => inspectScene(root))).toBe("no_meshes");
  });
});
