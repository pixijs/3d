/**
 * `meshlets`: the meshlet example's 529 carved stones, drawn by its `MeshletPipe` or by the engine's mesh pipe. The
 * same `Mesh3D`s either way; only their `renderPipeId` differs, as the example's `drawn by` row does.
 *
 * Each pair is meshlets against meshes on one scene and camera. The plain pair is the example's opening view, 13 m up
 * and 19 m back; `whole` stands back until every ring is on screen. `full` sets `detail` to 0, so every stone draws at
 * its finest, 25.8 million triangles: the scene before levels. Otherwise both paths drop a level under 60 pixels of
 * radius on screen, the meshlet pipe on the GPU and the mesh path in JavaScript, in `update`, where it costs: the
 * example's 40 on its 720-pixel-high view, scaled to the 1080 pixels benchy renders. The sun casts over a fixed box,
 * so neither path takes the light's fit; `noshadow` turns it off, to split the shadow map's share of the frame.
 * The rest change one thing, named by `change`, to split the gap. `meshes-full-unindexed` draws each finest geometry
 * with its index buffer expanded away, three vertices a triangle, as the meshlet pipe draws them: the vertex reuse an
 * index buffer gives. With no shadow map, `ground-noshadow` has no stones, `meshlets-cull-noshadow` runs the cull and
 * draws nothing, and `meshlets-nocone-noshadow` drops the facing test, to price what it saves. `meshlets-bothfaces`
 * draws both faces into the shadow map, as the pipe did until it matched the engine's shadow pass.
 *
 * The camera is still: each variant measures one view. WebGPU only, since the meshlet pipe is.
 */

import { Box, Geometry3D, getAttributeData, Material3D, Mesh3D, PlaneGeometry, Vector3 } from '@pixi/3d';
import { frame } from 'benchy';

import { LevelPick } from '../examples/instancing_meshlets/levelPick';
import { MeshletPipe } from '../examples/instancing_meshlets/MeshletPipe';
import { layOutRings, STONE_COLORS, STONE_SHAPES, stoneLevels } from '../examples/instancing_meshlets/scene';
import { clayMaterial } from '../examples/shared/theme/clay';
import type { PixiStage } from './stage.ts';

/** A type, not an interface, so it meets benchy's `Knobs` record */
type Knobs = {
  /** The stones' `renderPipeId`, `'meshlets'` or `'mesh'`, or `'none'` for no stones */
  pipe: string;
  detail: number;
  whole: boolean;
  shadows: boolean;
  /** The one thing the arm changes: `'none'`, `'unindexed'`, `'no-cone'`, `'cull-only'` or `'both-faces'` */
  change: string;
};

// One pipe for every run, which each run's view takes in its `pipes` option, and the stone geometries its levels name.
// Built once with the page; a run's `destroy` leaves them.
const levels = Object.fromEntries(STONE_SHAPES.map((shape) => [shape, stoneLevels(shape)]));
const meshlets = new MeshletPipe({
  levels: new Map(Object.values(levels).map(([finest, ...coarser]) => [finest, coarser])),
});
/** The pipe's own draw, which a `cull-only` run swaps for nothing */
const drawMeshlets = meshlets.draw.bind(meshlets);
/** Each shape's finest geometry with its index buffer expanded away, made on the first run that asks */
let unindexedLevels: Record<string, Geometry3D> | null = null;

/** The same triangles with no index buffer: three vertices each, as the meshlet pipe draws them */
function unindexed(geometry: Geometry3D): Geometry3D {
  const indices = geometry.indexBuffer.data as Uint32Array;
  const positions = getAttributeData(geometry, 'aPosition', 3);
  const normals = getAttributeData(geometry, 'aNormal', 3);
  const outPositions = new Float32Array(indices.length * 3);
  const outNormals = new Float32Array(indices.length * 3);

  for (let i = 0; i < indices.length; i++) {
    outPositions.set(positions.subarray(indices[i] * 3, indices[i] * 3 + 3), i * 3);
    outNormals.set(normals.subarray(indices[i] * 3, indices[i] * 3 + 3), i * 3);
  }

  return new Geometry3D({ positions: outPositions, normals: outNormals });
}

frame('meshlets', {
  variants: {
    meshlets: { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'none' },
    meshes: { pipe: 'mesh', detail: 60, whole: false, shadows: true, change: 'none' },
    'meshlets-whole': { pipe: 'meshlets', detail: 60, whole: true, shadows: true, change: 'none' },
    'meshes-whole': { pipe: 'mesh', detail: 60, whole: true, shadows: true, change: 'none' },
    'meshlets-full': { pipe: 'meshlets', detail: 0, whole: false, shadows: true, change: 'none' },
    'meshes-full': { pipe: 'mesh', detail: 0, whole: false, shadows: true, change: 'none' },
    'meshlets-whole-full': { pipe: 'meshlets', detail: 0, whole: true, shadows: true, change: 'none' },
    'meshes-whole-full': { pipe: 'mesh', detail: 0, whole: true, shadows: true, change: 'none' },
    'meshlets-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'none' },
    'meshes-noshadow': { pipe: 'mesh', detail: 60, whole: false, shadows: false, change: 'none' },
    'meshes-full-unindexed': { pipe: 'mesh', detail: 0, whole: false, shadows: true, change: 'unindexed' },
    'ground-noshadow': { pipe: 'none', detail: 60, whole: false, shadows: false, change: 'none' },
    'meshlets-cull-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'cull-only' },
    'meshlets-nocone-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'no-cone' },
    'meshlets-bothfaces': { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'both-faces' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  options: { pipes: [meshlets] },
  create(stage: PixiStage, { pipe, detail, whole, shadows, change }: Knobs) {
    const { view, lights } = stage;
    const materials = STONE_COLORS.map((color) => clayMaterial(color));
    const expand = change === 'unindexed';

    meshlets.detail = detail;
    meshlets.coneCull = change !== 'no-cone';
    meshlets.draw = change === 'cull-only' ? () => {} : drawMeshlets;
    meshlets['_shadowState'].culling = change !== 'both-faces';
    view.shadowQuality = 'medium';
    view.shadowFilter = 'pcf';
    lights.sun.castShadow = shadows;
    lights.sun.position.set(-10, 30, 20);
    lights.sun.lookAt({ x: 0, y: 0, z: 0 });
    lights.sun.shadow.bounds = new Box(new Vector3(-30, 0, -30), new Vector3(30, 4, 30));

    const ground = new Mesh3D({
      geometry: new PlaneGeometry({ width: 80, height: 80 }),
      material: new Material3D({ baseColor: 0xe8e4f0, roughness: 0.85 }),
      castShadow: false,
      rotation: { x: -Math.PI / 2, y: 0, z: 0 },
      parent: view.root,
    });
    const placements = pipe === 'none' ? [] : layOutRings(11);

    if (expand)
      unindexedLevels ??= Object.fromEntries(STONE_SHAPES.map((shape) => [shape, unindexed(levels[shape][0])]));
    const stones = placements.map(
      (stone) =>
        new Mesh3D({
          geometry: expand ? unindexedLevels![stone.shape] : levels[stone.shape][0],
          material: materials[stone.color],
          renderPipeId: pipe,
          castShadow: true,
          position: { x: stone.x, y: 0, z: stone.z },
          rotation: { x: stone.lean, y: stone.yaw, z: 0 },
          scale: { x: stone.scale, y: stone.scale, z: stone.scale },
          parent: view.root,
        }),
    );
    const levelPick = new LevelPick(
      stones,
      placements.map((stone) => levels[stone.shape]),
    );

    view.camera.fov = 40;
    view.camera.position.set(0, whole ? 50 : 13, whole ? 54 : 19);
    view.camera.lookAt({ x: 0, y: 0.5, z: 0 });

    return {
      simulate() {},
      update() {
        if (pipe === 'mesh') levelPick.update(view.camera, view.height, detail);
      },
      destroy() {
        for (const stone of stones) stone.destroy();
        ground.destroy({ geometry: true, material: true });
        for (const material of materials) material.destroy();
      },
    };
  },
});
