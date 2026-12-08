/**
 * `meshlets`: the meshlet example's 529 carved stones, drawn by its `MeshletPipe` or by the engine's mesh pipe. The
 * same `Mesh3D`s either way; only their `renderPipeId` differs, as the example's `drawn by` row does.
 *
 * Each pair is meshlets against meshes on one scene and camera. The plain pair is the example's opening view, 13 m up
 * and 19 m back; `whole` stands back until every ring is on screen. `full` sets `detail` to 0, so every stone draws at
 * its finest, 25.8 million triangles: the scene before levels. Otherwise both paths drop a level under 40 pixels of
 * radius on screen, the meshlet pipe on the GPU and the mesh path in JavaScript, in `update`, where it costs. The sun
 * casts on every variant, over a fixed box, so neither path takes the light's fit.
 *
 * The camera is still: each variant measures one view. WebGPU only, since the meshlet pipe is.
 */

import { Box, Material3D, Mesh3D, PlaneGeometry, Vector3 } from '@pixi/3d';
import type { DrawPipe } from '@pixi/3d';
import { frame } from 'benchy';

import { LevelPick } from '../examples/instancing_meshlets/levelPick';
import { MeshletPipe } from '../examples/instancing_meshlets/MeshletPipe';
import { layOutRings, STONE_COLORS, STONE_SHAPES, stoneLevels } from '../examples/instancing_meshlets/scene';
import { clayMaterial } from '../examples/shared/theme/clay';
import type { PixiStage } from './stage.ts';

interface Knobs {
  pipe: 'meshlets' | 'mesh';
  detail: number;
  whole: boolean;
}

frame('meshlets', {
  variants: {
    meshlets: { pipe: 'meshlets', detail: 40, whole: false },
    meshes: { pipe: 'mesh', detail: 40, whole: false },
    'meshlets-whole': { pipe: 'meshlets', detail: 40, whole: true },
    'meshes-whole': { pipe: 'mesh', detail: 40, whole: true },
    'meshlets-full': { pipe: 'meshlets', detail: 0, whole: false },
    'meshes-full': { pipe: 'mesh', detail: 0, whole: false },
    'meshlets-whole-full': { pipe: 'meshlets', detail: 0, whole: true },
    'meshes-whole-full': { pipe: 'mesh', detail: 0, whole: true },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  create(stage: PixiStage, { pipe, detail, whole }: Knobs) {
    const { view, lights } = stage;
    const levels = Object.fromEntries(STONE_SHAPES.map((shape) => [shape, stoneLevels(shape)]));
    const materials = STONE_COLORS.map((color) => clayMaterial(color));
    const meshlets = new MeshletPipe({
      levels: new Map(Object.values(levels).map(([finest, ...coarser]) => [finest, coarser])),
    });
    // The view takes its pipes at construction, before `create`, and routes nodes by the id map that construction
    // fills, which is private: the pipe goes into both, as the grass bench does into `_pipes` (ENGINE-LOG.md, entry 24).
    const pipeById = (view as unknown as { _pipeById: Record<string, DrawPipe> })._pipeById;

    meshlets.detail = detail;
    view._pipes.push(meshlets);
    pipeById[meshlets.id] = meshlets;

    view.shadowQuality = 'medium';
    view.shadowFilter = 'pcf';
    lights.sun.castShadow = true;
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
    const placements = layOutRings(11);
    const stones = placements.map(
      (stone) =>
        new Mesh3D({
          geometry: levels[stone.shape][0],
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
    view.camera.position.set(0, whole ? 46 : 13, whole ? 50 : 19);
    view.camera.lookAt({ x: 0, y: 0.5, z: 0 });

    return {
      simulate() {},
      update() {
        if (pipe === 'mesh') levelPick.update(view.camera, view.height, detail);
      },
      destroy() {
        for (const stone of stones) stone.destroy();
        ground.destroy({ geometry: true, material: true });
        view._pipes.splice(view._pipes.indexOf(meshlets), 1);
        delete pipeById[meshlets.id];
        meshlets.unload();
        for (const shape of Object.values(levels)) for (const geometry of shape) geometry.destroy();
        for (const material of materials) material.destroy();
      },
    };
  },
});
