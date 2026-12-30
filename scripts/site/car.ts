import {
  BoxGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Shape,
  type BufferGeometry,
} from "three";
import { glbBytes } from "../../src/lib/testing/fixtures/glb.ts";

/** An invented car as a binary glTF file, so the Garage has a model to show: metres, the front along +x, y up. */
const PAINT = [0.05, 0.36, 0.31];
const GLASS = [0.03, 0.05, 0.06];
const RUBBER = [0.02, 0.02, 0.022];
const METAL = [0.55, 0.58, 0.6];

type Piece = { geometry: BufferGeometry; color: number[]; metal: number };

const WIDTH = 1.78;
const FRONT_AXLE = 1.32;
const REAR_AXLE = -1.3;
const WHEEL = 0.34;

function extrude(shape: Shape, width: number, bevel: number): BufferGeometry {
  return new ExtrudeGeometry(shape, {
    depth: width - 2 * bevel,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 4,
    curveSegments: 20,
  }).translate(0, 0, -(width - 2 * bevel) / 2);
}

function lowerBody(): Shape {
  const s = new Shape();
  s.moveTo(-2.12, 0.34);
  s.lineTo(REAR_AXLE - 0.42, 0.3);
  s.absarc(REAR_AXLE, 0.34, 0.42, Math.PI, 0, true);
  s.lineTo(FRONT_AXLE - 0.42, 0.26);
  s.absarc(FRONT_AXLE, 0.34, 0.42, Math.PI, 0, true);
  s.lineTo(2.1, 0.32);
  s.quadraticCurveTo(2.24, 0.42, 2.18, 0.66);
  s.quadraticCurveTo(2.0, 0.86, 1.1, 0.94);
  s.lineTo(-2.0, 0.98);
  s.quadraticCurveTo(-2.24, 0.9, -2.2, 0.6);
  s.closePath();
  return s;
}

function cabin(inset: number): Shape {
  const s = new Shape();
  s.moveTo(1.02 - inset, 0.92);
  s.quadraticCurveTo(0.5, 1.3, 0.12 - inset, 1.42 - inset);
  s.quadraticCurveTo(-0.9, 1.5 - inset, -1.72 + inset, 1.38 - inset);
  s.lineTo(-2.04 + inset, 0.94);
  s.closePath();
  return s;
}

function roof(): Shape {
  const s = new Shape();
  s.moveTo(0.2, 1.4);
  s.quadraticCurveTo(-0.9, 1.52, -1.76, 1.38);
  s.lineTo(-1.74, 1.33);
  s.quadraticCurveTo(-0.9, 1.45, 0.24, 1.35);
  s.closePath();
  return s;
}

function box(
  [w, h, d]: [number, number, number],
  [x, y, z]: [number, number, number],
): BufferGeometry {
  return new BoxGeometry(w, h, d).translate(x, y, z);
}

function wheel(x: number, side: number): Piece[] {
  const z = side * (WIDTH / 2 - 0.12);
  const lay = (geometry: BufferGeometry, offset: number) =>
    geometry.rotateX(Math.PI / 2).translate(x, WHEEL, z + side * offset);
  return [
    {
      geometry: lay(new CylinderGeometry(WHEEL, WHEEL, 0.22, 40), 0),
      color: RUBBER,
      metal: 0,
    },
    {
      geometry: lay(new CylinderGeometry(0.22, 0.22, 0.02, 32), 0.115),
      color: METAL,
      metal: 0.6,
    },
    {
      geometry: lay(new CylinderGeometry(0.06, 0.06, 0.03, 20), 0.125),
      color: RUBBER,
      metal: 0,
    },
  ];
}

function roofBox(): BufferGeometry {
  const s = new Shape();
  s.moveTo(-1.45, 1.6);
  s.lineTo(0.1, 1.6);
  s.quadraticCurveTo(0.38, 1.64, 0.2, 1.76);
  s.quadraticCurveTo(-0.1, 1.9, -1.3, 1.88);
  s.quadraticCurveTo(-1.52, 1.86, -1.45, 1.6);
  return extrude(s, 0.74, 0.05);
}

function lamp(): BufferGeometry[] {
  return [-1, 1].map((side) =>
    box([0.05, 0.09, 0.34], [2.17, 0.68, side * 0.6]),
  );
}

const NODES: Record<string, Piece[]> = {
  Body: [
    { geometry: extrude(lowerBody(), WIDTH, 0.06), color: PAINT, metal: 0.2 },
    { geometry: extrude(cabin(0.02), 1.5, 0.05), color: GLASS, metal: 0.3 },
    { geometry: extrude(roof(), 1.52, 0.02), color: PAINT, metal: 0.2 },
    ...lamp().map((geometry) => ({
      geometry,
      color: [0.9, 0.92, 0.85],
      metal: 0,
    })),
  ],
  Wheel_FL: wheel(FRONT_AXLE, -1),
  Wheel_FR: wheel(FRONT_AXLE, 1),
  Wheel_RL: wheel(REAR_AXLE, -1),
  Wheel_RR: wheel(REAR_AXLE, 1),
  Engine: [
    { geometry: box([0.62, 0.34, 0.8], [1.5, 0.6, 0]), color: METAL, metal: 1 },
  ],
  Battery: [
    {
      geometry: box([1.7, 0.12, 1.2], [0, 0.32, 0]),
      color: [0.2, 0.22, 0.25],
      metal: 0.4,
    },
  ],
  Roof_Box: [
    { geometry: roofBox(), color: [0.07, 0.08, 0.09], metal: 0.1 },
    ...[-0.2, -1.1].map((x) => ({
      geometry: box([0.06, 0.16, 1.3], [x, 1.52, 0]),
      color: METAL,
      metal: 0.6,
    })),
  ],
};

export function carModel(): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const materials: object[] = [];
  const add = (array: Float32Array, bounds: boolean) => {
    const bytes = new Uint8Array(
      array.buffer,
      array.byteOffset,
      array.byteLength,
    );
    bufferViews.push({
      buffer: 0,
      byteOffset: size,
      byteLength: bytes.byteLength,
    });
    chunks.push(bytes);
    size += bytes.byteLength;
    const axis = (i: number) => array.filter((_, at) => at % 3 === i);
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType: 5126,
      count: array.length / 3,
      type: "VEC3",
      ...(bounds
        ? {
            min: [0, 1, 2].map((i) => axis(i).reduce((a, b) => Math.min(a, b))),
            max: [0, 1, 2].map((i) => axis(i).reduce((a, b) => Math.max(a, b))),
          }
        : {}),
    });
    return accessors.length - 1;
  };
  const meshes = Object.values(NODES).map((pieces) => ({
    primitives: pieces.map(({ geometry, color, metal }) => {
      const flat = geometry.index ? geometry.toNonIndexed() : geometry;
      materials.push({
        pbrMetallicRoughness: {
          baseColorFactor: [...color, 1],
          metallicFactor: metal,
          roughnessFactor: 0.45,
        },
      });
      return {
        attributes: {
          POSITION: add(
            flat.getAttribute("position").array as Float32Array,
            true,
          ),
          NORMAL: add(flat.getAttribute("normal").array as Float32Array, false),
        },
        material: materials.length - 1,
      };
    }),
  }));
  const bin = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bin.set(chunk, at);
    at += chunk.byteLength;
  }
  const names = Object.keys(NODES);
  return glbBytes(
    {
      asset: { version: "2.0", generator: "hauswart demo" },
      scene: 0,
      scenes: [{ nodes: names.map((_, i) => i) }],
      nodes: names.map((name, mesh) => ({ name, mesh })),
      meshes,
      materials,
      accessors,
      bufferViews,
      buffers: [{ byteLength: size }],
    },
    bin,
  );
}
