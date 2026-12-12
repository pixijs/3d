/**
 * @packageDocumentation
 * @document __docs__/getting-started/introduction.md
 * @document __docs__/getting-started/installation.md
 * @document __docs__/getting-started/quick-start.md
 * @document __docs__/getting-started/porting-from-threejs.md
 * @document __docs__/concepts/scene-graph.md
 * @document __docs__/concepts/view3d.md
 * @document __docs__/concepts/resources.md
 * @document __docs__/concepts/webgl-and-webgpu.md
 * @document scene/__docs__/scene.md
 * @document materials/__docs__/materials.md
 * @document scene/__docs__/environment.md
 * @document assets/__docs__/models.md
 * @document animation/__docs__/animation.md
 * @document events/__docs__/interaction.md
 * @document __docs__/concepts/rendering.md
 * @document __docs__/concepts/performance.md
 * @document core/__docs__/container-texture.md
 * @document post-processing/__docs__/post-processing.md
 * @document extras/__docs__/particles.md
 * @document math/__docs__/math.md
 * @document extras/__docs__/debugging.md
 */

export * from './animation';
export * from './assets';
export * from './core';
/** The backend folders stay out of the docs, but a pipe calls these two as `renderer.material3d`, so they get a page */
export * from './core/gl/shader/MaterialSystemGl';
export * from './core/gpu/shader/MaterialSystemGpu';
export * from './events';
export * from './extras';
export * from './geometry';
export * from './materials';
export * from './math';
export * from './pipes';
export * from './post-processing';
export * from './scene';
export * from './utils';
