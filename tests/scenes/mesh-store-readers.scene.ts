import type { TestScene } from '@test-utils';

import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { VelocityViewer } from '~/extras/debug/VelocityViewer';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Geometry3D } from '~/geometry/Geometry3D';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { Skeleton } from '~/scene/Skeleton';
import { View3D } from '~/scene/View3D';

const VIEW_SIZE = 320;
const TUBE_HEIGHT = 1.6;
const TUBE_RADIUS = 0.24;
const TUBE_RINGS = 16;
const TUBE_SIDES = 16;
const SLOT_COUNT = 4;

const slotShapeBit: ShaderBit = {
  name: 'sceneSlotShape',
  level: 'shape',
  bindings: { instance: { shape: 'vec4<f32>', tint: 'vec4<f32>' } },
  gpu: {
    vertex: {
      beforeTransform: 'position = vec4<f32>(position.x, (position.y + 0.5) * instance.shape.x, position.z, 1.0);',
    },
    fragment: { material: 'albedo *= instance.tint.rgb;' },
  },
  gl: {
    vertex: {
      beforeTransform: 'position = vec4(position.x, (position.y + 0.5) * instance.shape.x, position.z, 1.0);',
    },
    fragment: { material: 'albedo *= instance.tint.rgb;' },
  },
};

const slotTints = [
  [1, 0.25, 0.2],
  [1, 0.8, 0.15],
  [0.2, 0.85, 0.35],
  [0.25, 0.45, 1],
] as const;

const slotHeights = [0.5, 0.9, 1.3, 1.7] as const;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);

  return t * t * (3 - 2 * t);
}

function tubeArrays() {
  const ringVerts = TUBE_SIDES + 1;
  const count = (TUBE_RINGS + 1) * ringVerts;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const bulge = new Float32Array(count * 3);
  const joints = new Uint8Array(count * 4);
  const weights = new Float32Array(count * 4);

  for (let ring = 0; ring <= TUBE_RINGS; ring++) {
    const along = ring / TUBE_RINGS;
    const y = along * TUBE_HEIGHT;
    const upperWeight = smoothstep(0.35, 0.65, along);
    const bulgeAmount = Math.sin(along * Math.PI) * 0.3;

    for (let side = 0; side <= TUBE_SIDES; side++) {
      const angle = (side / TUBE_SIDES) * Math.PI * 2;
      const nx = Math.cos(angle);
      const nz = Math.sin(angle);
      const vertex = ring * ringVerts + side;
      const p = vertex * 3;
      const j = vertex * 4;

      positions[p] = nx * TUBE_RADIUS;
      positions[p + 1] = y;
      positions[p + 2] = nz * TUBE_RADIUS;
      normals[p] = nx;
      normals[p + 2] = nz;
      bulge[p] = nx * bulgeAmount;
      bulge[p + 2] = nz * bulgeAmount;
      joints[j + 1] = 1;
      weights[j] = 1 - upperWeight;
      weights[j + 1] = upperWeight;
    }
  }

  const indices: number[] = [];

  for (let ring = 0; ring < TUBE_RINGS; ring++) {
    for (let side = 0; side < TUBE_SIDES; side++) {
      const a = ring * ringVerts + side;
      const b = a + 1;
      const c = a + ringVerts;
      const d = c + 1;

      indices.push(a, c, b, b, c, d);
    }
  }

  return { positions, normals, bulge, joints, weights, indices: new Uint32Array(indices) };
}

function bendQuaternion(angle: number): [number, number, number, number] {
  return [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
}

function poseBend(skeleton: Skeleton, angle: number): void {
  skeleton.setLocalTRS(1, 0, TUBE_HEIGHT / 2, 0, ...bendQuaternion(angle));
}

function buildReaders(view3d: View3D) {
  const tube = tubeArrays();

  const ground = new Mesh3D({
    geometry: new PlaneGeometry({ width: 9, height: 9 }),
    material: new Material3D({ baseColor: 0xb8b4aa, metallic: 0, roughness: 0.9 }),
    castShadow: false,
  });

  ground.rotation.set(-Math.PI / 2, 0, 0);
  view3d.root.addChild(ground);

  const halfHeightInverseBind = new Matrix4().makeTranslation(0, -TUBE_HEIGHT / 2, 0);
  const inverseBindMatrices = new Float32Array(32);

  inverseBindMatrices.set(new Matrix4().elements, 0);
  inverseBindMatrices.set(halfHeightInverseBind.elements, 16);

  const skeleton = new Skeleton({
    parent: new Int16Array([-1, 0]),
    joints: new Int16Array([0, 1]),
    inverseBindMatrices,
  });

  poseBend(skeleton, 0.9);

  const skinned = new Mesh3D({
    geometry: new Geometry3D({
      positions: tube.positions,
      normals: tube.normals,
      indices: tube.indices,
      joints: tube.joints,
      weights: tube.weights,
      quantizeNormals: false,
    }),
    material: new Material3D({ baseColor: 0xe08a3c, metallic: 0, roughness: 0.55, doubleSided: true }),
    skeleton,
  });

  skinned.position.set(-0.3, 0, 0.1);
  view3d.root.addChild(skinned);

  const morphed = new Mesh3D({
    geometry: new Geometry3D({
      positions: tube.positions,
      normals: tube.normals,
      indices: tube.indices,
      morphTargets: [{ positions: tube.bulge }],
      quantizeNormals: false,
    }),
    material: new Material3D({ baseColor: 0x8a5cd6, metallic: 0, roughness: 0.55, doubleSided: true }),
    weights: new Float32Array([0.8]),
  });

  morphed.position.set(-1.9, 0, 1);
  view3d.root.addChild(morphed);

  const cube = new CubeGeometry({ width: 0.4, height: 1, depth: 0.4 });
  const slotMaterial = new Material3D({ baseColor: 0xffffff, metallic: 0, roughness: 0.6, extraBits: [slotShapeBit] });
  const slotMatrix = new Matrix4();
  const batched = new BatchedMesh3D({
    size: SLOT_COUNT,
    instanceData: {
      shape: { value: [1, 0, 0, 0], type: 'vec4<f32>' },
      tint: { value: [1, 1, 1, 1], type: 'vec4<f32>' },
    },
  });

  for (let i = 0; i < SLOT_COUNT; i++) {
    const [r, g, b] = slotTints[i];

    batched.setGeometryAt(i, cube);
    batched.setMaterialAt(i, slotMaterial);
    batched.setMatrixAt(i, slotMatrix.makeTranslation(1.2 + (i % 2) * 0.75, 0, 0.6 - Math.floor(i / 2) * 0.9));
    batched.setPassesAt(i, RenderPassBit.OPAQUE | RenderPassBit.SHADOW);
    batched.setInstanceDataAt(i, 'shape', slotHeights[i], 0, 0, 0);
    batched.setInstanceDataAt(i, 'tint', r, g, b, 1);
  }

  view3d.root.addChild(batched);

  const sun = new DirectionalLight({ color: 0xfff4e0, intensity: 4, castShadow: true });

  sun.rotation.set(-0.8, 0.55, 0);
  view3d.root.addChild(sun, new AmbientLight({ color: 0xffffff, intensity: 0.35 }));

  view3d.camera.fov = 50;
  view3d.camera.position.set(-0.3, 4, 6.6);
  view3d.camera.lookAt({ x: -0.35, y: 0.75, z: 0.2 });

  return () => {
    poseBend(skeleton, 1.1);
    morphed.weights![0] = 1;
    morphed.position.set(-1.8, 0, 1.05);
    batched.setMatrixAt(3, slotMatrix.makeTranslation(1.95, 0, -0.3));
    view3d.camera.position.set(0, 4.15, 6.45);
    view3d.camera.lookAt({ x: -0.3, y: 0.75, z: 0.2 });
  };
}

export const scene: TestScene = {
  app: {
    width: VIEW_SIZE * 2,
    height: VIEW_SIZE,
    backgroundColor: 0x1a1d24,
    autoStart: false,
  },
  create: async (app) => {
    const lit = new View3D({ width: VIEW_SIZE, height: VIEW_SIZE, shadowQuality: 'medium' });
    const velocity = new View3D({
      width: VIEW_SIZE,
      height: VIEW_SIZE,
      shadowQuality: 'medium',
      passes: [new VelocityViewer({ scale: 0.3 })],
    });

    velocity.position.set(VIEW_SIZE, 0);
    app.stage.addChild(lit, velocity);

    const moveLit = buildReaders(lit);
    const moveVelocity = buildReaders(velocity);

    app.render();

    moveLit();
    moveVelocity();
  },
};
