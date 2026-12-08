/**
 * The meshlet benches' scene: the example's 529 carved stones on a ground, drawn by its `MeshletPipe` or by the
 * engine's mesh pipe. The same `Mesh3D`s either way; only their `renderPipeId` differs, as the example's `drawn by`
 * row does. Each knob is one of the benches' variant knobs; `change` names the one thing an arm changes.
 *
 * The plain view is the example's opening one, 13 m up and 19 m back; `whole` stands back until every ring is on
 * screen. A `detail` of 0 draws every stone at its finest, 25.8 million triangles. Both paths drop a level under
 * `detail` pixels of radius on screen, the meshlet pipe on the GPU and the mesh path in JavaScript, in `update`, where
 * it costs. The sun casts over a fixed box, so neither path takes the light's fit; `shadows` off splits the shadow
 * map's share of the frame. The camera is still: each variant measures one view.
 */

import { Box, Geometry3D, getAttributeData, Material3D, Mesh3D, PlaneGeometry, Vector3 } from '@pixi/3d';

import { LevelPick } from '../examples/instancing_meshlets/levelPick';
import { MeshletPipe } from '../examples/instancing_meshlets/MeshletPipe';
import { layOutRings, STONE_COLORS, STONE_SHAPES, stoneLevels } from '../examples/instancing_meshlets/scene';
import { clayMaterial } from '../examples/shared/theme/clay';
import type { PixiStage } from './stage.ts';

/** A type, not an interface, so it meets benchy's `Knobs` record */
export type MeshletKnobs = {
  /** The stones' `renderPipeId`, `'meshlets'` or `'mesh'`, or `'none'` for no stones */
  pipe: string;
  detail: number;
  whole: boolean;
  shadows: boolean;
  /**
   * What the arm changes, its parts joined with `+`: `'none'`; `'unindexed'`, each finest mesh geometry with its
   * index buffer expanded away; `'no-cone'`, no facing test; `'cull-only'`, the cull and no draw; `'both-faces'`, both
   * faces in the shadow map; `'indexed'`, the meshlets drawn through the index buffer the cull fills; `'shadow-cone'`,
   * the facing test in the shadow map too; `'corner-vertices'`, each corner's own copy of its vertex; `'triangles'`,
   * the index buffer's facing test a triangle
   */
  change: string;
};

// One pipe for every run, which each run's view takes in its `pipes` option, and the stone geometries its levels name.
// Built once with the page; a run's `destroy` leaves them.
const levels = Object.fromEntries(STONE_SHAPES.map((shape) => [shape, stoneLevels(shape)]));

export const meshlets = new MeshletPipe({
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

/** A bench's `create`: the scene for one variant's knobs */
export function createMeshletScene(stage: PixiStage, { pipe, detail, whole, shadows, change }: MeshletKnobs) {
  const { view, lights } = stage;
  const materials = STONE_COLORS.map((color) => clayMaterial(color));
  // Changes join with `+`: `indexed+shadow-cone` is both.
  const changes = change.split('+');
  const expand = change === 'unindexed';

  meshlets.detail = detail;
  meshlets.coneCull = change !== 'no-cone';
  meshlets.draw = change === 'cull-only' ? () => {} : drawMeshlets;
  meshlets.indexed = changes.includes('indexed');
  meshlets.shadowCone = changes.includes('shadow-cone');
  meshlets.cornerVertices = changes.includes('corner-vertices');
  meshlets.triangleCull = changes.includes('triangles');
  meshlets['_draws'].shadowState.culling = change !== 'both-faces';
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

  if (expand) unindexedLevels ??= Object.fromEntries(STONE_SHAPES.map((shape) => [shape, unindexed(levels[shape][0])]));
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
}
