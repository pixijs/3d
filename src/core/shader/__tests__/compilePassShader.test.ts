import { getApp, renderFrame } from '@test-utils';
import { BindGroup, BufferImageSource, Geometry, Texture, UniformGroup } from 'pixi.js';
import type { Renderer, Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDrawOptions } from '~/core/DrawPipe';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { RenderSession } from '~/core/render-passes/RenderSession';
import type { MaterialShaderForm } from '~/core/shader/bits/materialBindingsBit';
import type { MaterialShaderInputs } from '~/core/shader/MaterialShaderInputs';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { Geometry3D } from '~/geometry/Geometry3D';
import type { BaseMaterial3D } from '~/materials/BaseMaterial3D';
import { Material3D } from '~/materials/pbr/Material3D';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { SpotLight } from '~/scene/lights/SpotLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;

const POSITIONS = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
const NORMALS = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
const UVS = [0, 1, 1, 1, 1, 0, 0, 0];
const INDICES = [0, 1, 2, 0, 2, 3];

const TILT = 0.5;

const quadBit: ShaderBit = {
  name: 'compilePassShaderTestQuad',
  attributes: { aPosition: 'float32x3' },
  bindings: { pipe: { uQuadMatrix: 'mat4x4<f32>', uRow: 'f32' } },
  gpu: {
    vertex: {
      fetch: /* wgsl */ `
        position = vec4<f32>(input.aPosition, 1.0);
        modelMatrix = pipe.uQuadMatrix;
        vMaterialIndex = u32(pipe.uRow);
      `,
    },
  },
  gl: {
    vertex: {
      fetch: /* glsl */ `
        position = vec4(aPosition, 1.0);
        modelMatrix = uQuadMatrix;
        vMaterialIndex = uint(uRow);
      `,
    },
  },
};

const quadOwnUvBit: ShaderBit = {
  name: 'compilePassShaderTestQuadOwnUv',
  attributes: { aQuadUV: 'float32x2' },
  gpu: { vertex: { fetch: 'uv = input.aQuadUV;' } },
  gl: { vertex: { fetch: 'uv = aQuadUV;' } },
};

const quadBits = [quadBit];
const quadInputs: MaterialShaderInputs = { normal: true, uv: 'float32x2' };
const ownUvBits = [quadBit, quadOwnUvBit];
const ownUvInputs: MaterialShaderInputs = { normal: true, pipeUv: true };

class MaterialQuadPipe implements DrawPipe {
  public readonly modes = DrawModeBit.SHADED | DrawModeBit.DEPTH;
  public enabled = true;
  public castsShadow = false;
  public form: MaterialShaderForm = 'direct';
  public ownUv = false;

  private readonly _geometry = new Geometry({
    attributes: {
      aPosition: { buffer: POSITIONS, format: 'float32x3' },
      aNormal: { buffer: NORMALS, format: 'float32x3' },
      aUV: { buffer: UVS, format: 'float32x2' },
      aQuadUV: { buffer: UVS, format: 'float32x2' },
    },
    indexBuffer: INDICES,
  });

  private readonly _uniforms = new UniformGroup({
    uQuadMatrix: { value: new Float32Array(new Matrix4().makeRotationY(TILT).elements), type: 'mat4x4<f32>' },
    uRow: { value: 0, type: 'f32' },
  });

  private readonly _bindGroup = new BindGroup({ pipe: this._uniforms });

  private _shaders: Partial<Record<MaterialShaderForm | 'shadow' | 'ownUv', Shader>> = {};

  constructor(private readonly _material: BaseMaterial3D) {}

  public onShaderSettingsChanged(): void {
    this._shaders = {};
  }

  public hasDraws(passBit: number): boolean {
    if (!this.enabled) return false;

    return passBit === RenderPassBit.OPAQUE || (this.castsShadow && passBit === RenderPassBit.SHADOW);
  }

  public draw(options: PipeDrawOptions, session: RenderSession): void {
    if (!this.hasDraws(options.passBit)) return;

    const material = this._material;
    const materialSystem = session.renderer.material3d;
    const view3d = session.view3d;
    const pass = view3d.passByBit[options.passBit];
    const inShadowMap = options.passBit === RenderPassBit.SHADOW;
    const key = inShadowMap ? 'shadow' : this.ownUv ? 'ownUv' : this.form;
    const shader = (this._shaders[key] ??= materialSystem.compilePassShader(
      material,
      pass,
      view3d,
      this.ownUv ? ownUvBits : quadBits,
      { inputs: this.ownUv ? ownUvInputs : quadInputs, form: this.form },
    ).shader);

    if (this.form === 'direct') materialSystem.bindMaterial(shader, material);
    this._uniforms.uniforms.uRow = material.materialIndex;
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = options.cameraData.bindGroup;
    shader.groups[2] = this._bindGroup;
    session.renderer.encoder.draw({
      geometry: this._geometry,
      shader,
      state: inShadowMap ? pass.descriptor!.state! : material.state,
    });
  }
}

function checkerTexture(): Texture {
  return new Texture({
    source: new BufferImageSource({
      resource: new Uint8Array([255, 255, 255, 255, 255, 64, 64, 255, 64, 255, 64, 255, 64, 64, 255, 255]),
      width: 2,
      height: 2,
      format: 'rgba8unorm',
      scaleMode: 'nearest',
    }),
  });
}

function bumpTexture(): Texture {
  return new Texture({
    source: new BufferImageSource({
      resource: new Uint8Array([230, 128, 200, 255, 26, 128, 200, 255, 128, 230, 200, 255, 128, 26, 200, 255]),
      width: 2,
      height: 2,
      format: 'rgba8unorm',
      scaleMode: 'nearest',
    }),
  });
}

function worstDifference(a: Uint8ClampedArray | Uint8Array, b: Uint8ClampedArray | Uint8Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));

  return worst;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`material3d.compilePassShader (${preference})`, () => {
    it("draws a material on a pipe's own vertices, with the attributes its inputs name, as a mesh draws it", async () => {
      const app = await getApp<Renderer>({
        id: `compile-material-shader-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const texture = checkerTexture();
        const options = { baseColor: 0xc08040, baseColorTexture: texture, roughness: 0.4 };
        const pipeMaterial = new Material3D(options);
        const meshMaterial = new Material3D(options);
        const pipe = new MaterialQuadPipe(pipeMaterial);

        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        const mesh = new Mesh3D({
          geometry: new Geometry3D({
            positions: new Float32Array(POSITIONS),
            normals: new Float32Array(NORMALS),
            uvs: new Float32Array(UVS),
            indices: new Uint16Array(INDICES),
          }),
          material: meshMaterial,
        });
        mesh.rotation.y = TILT;
        view3d.root.addChild(mesh, new AmbientLight({ intensity: 0.5 }), new DirectionalLight({ intensity: 3 }));
        view3d.camera.position.set(0, 0, 4);
        app.stage.addChild(view3d);

        const drawEach = async (): Promise<{ pipe: Uint8ClampedArray; mesh: Uint8ClampedArray }> => {
          pipe.enabled = true;
          mesh.visible = false;
          const fromPipe = (await renderFrame(app)).slice();

          pipe.enabled = false;
          mesh.visible = true;
          const fromMesh = (await renderFrame(app)).slice();

          return { pipe: fromPipe, mesh: fromMesh };
        };

        const first = await drawEach();
        const lit = first.mesh.reduce((count, value, i) => count + (i % 4 === 3 && value > 0 ? 1 : 0), 0);

        expect(lit, 'the mesh covers part of the view').toBeGreaterThan(SIZE * 4);
        expect(worstDifference(first.pipe, first.mesh), 'texture, lighting and tone curve match').toBeLessThanOrEqual(
          1,
        );

        pipeMaterial.baseColor = 0x4080c0;
        meshMaterial.baseColor = 0x4080c0;
        const recoloured = await drawEach();

        expect(worstDifference(recoloured.mesh, first.mesh), 'the new colour shows').toBeGreaterThan(20);
        expect(
          worstDifference(recoloured.pipe, recoloured.mesh),
          "the pipe's draw follows its material",
        ).toBeLessThanOrEqual(1);

        view3d.fog = { type: 'linear', color: 0xff00ff, near: 2, far: 5 };
        const fogged = await drawEach();

        expect(worstDifference(fogged.mesh, recoloured.mesh), 'the fog shows').toBeGreaterThan(20);
        expect(
          worstDifference(fogged.pipe, fogged.mesh),
          'the shader compiled again, with the fog',
        ).toBeLessThanOrEqual(1);

        view3d.destroy({ children: true, geometry: true, material: true });
        pipeMaterial.destroy();
        texture.destroy(true);
      } finally {
        app.destroy();
      }
    });

    it('reads a normal map at the uv a pipe sets itself, when its inputs say `pipeUv`', async () => {
      const app = await getApp<Renderer>({
        id: `compile-pass-shader-pipe-uv-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const bumps = bumpTexture();
        const options = { baseColor: 0xc08040, roughness: 0.4, normalTexture: bumps };
        const pipeMaterial = new Material3D(options);
        const meshMaterial = new Material3D(options);
        const flatMaterial = new Material3D({ baseColor: 0xc08040, roughness: 0.4 });
        const pipe = new MaterialQuadPipe(pipeMaterial);
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        const mesh = new Mesh3D({
          geometry: new Geometry3D({
            positions: new Float32Array(POSITIONS),
            normals: new Float32Array(NORMALS),
            uvs: new Float32Array(UVS),
            indices: new Uint16Array(INDICES),
          }),
          material: meshMaterial,
        });

        pipe.ownUv = true;
        mesh.rotation.y = TILT;
        view3d.root.addChild(mesh, new AmbientLight({ intensity: 0.5 }), new DirectionalLight({ intensity: 3 }));
        view3d.camera.position.set(0, 0, 4);
        app.stage.addChild(view3d);

        mesh.visible = false;
        const fromPipe = (await renderFrame(app)).slice();

        pipe.enabled = false;
        mesh.visible = true;
        const fromMesh = (await renderFrame(app)).slice();

        mesh.material = flatMaterial;
        const flat = (await renderFrame(app)).slice();

        expect(worstDifference(fromMesh, flat), 'the normal map shows on the mesh').toBeGreaterThan(20);
        expect(worstDifference(fromPipe, fromMesh), 'and the same on the pipe').toBeLessThanOrEqual(1);

        view3d.destroy({ children: true, geometry: true, material: true });
        pipeMaterial.destroy();
        meshMaterial.destroy();
        bumps.destroy(true);
      } finally {
        app.destroy();
      }
    });

    it("casts the shadow a mesh casts when it draws with the shadow pass's state", async () => {
      const app = await getApp<Renderer>({
        id: `compile-pass-shader-shadow-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const pipeMaterial = new Material3D({ baseColor: 0xc08040 });
        const pipe = new MaterialQuadPipe(pipeMaterial);
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        const quadGeometry = new Geometry3D({
          positions: new Float32Array(POSITIONS),
          normals: new Float32Array(NORMALS),
          uvs: new Float32Array(UVS),
          indices: new Uint16Array(INDICES),
        });
        const mesh = new Mesh3D({
          geometry: quadGeometry,
          material: new Material3D({ baseColor: 0xc08040 }),
          castShadow: true,
        });
        const wall = new Mesh3D({
          geometry: quadGeometry,
          material: new Material3D({ baseColor: 0xffffff }),
          castShadow: false,
        });
        const spot = new SpotLight({ intensity: 60, range: 30, coneAngle: 50, castShadow: true });

        mesh.rotation.y = TILT;
        wall.scale.set(5);
        wall.position.z = -2;
        spot.position.set(3, 2, 5);
        view3d.root.addChild(mesh, wall, spot, new AmbientLight({ intensity: 0.3 }));
        spot.lookAt({ x: 0, y: 0, z: -1 });
        view3d.camera.position.set(0, 0, 7);
        app.stage.addChild(view3d);

        pipe.castsShadow = true;
        mesh.visible = false;
        const fromPipe = (await renderFrame(app)).slice();

        pipe.castsShadow = false;
        const unshadowed = (await renderFrame(app)).slice();

        pipe.enabled = false;
        mesh.visible = true;
        const fromMesh = (await renderFrame(app)).slice();

        expect(worstDifference(fromPipe, unshadowed), 'the quad darkens the wall behind it').toBeGreaterThan(20);
        expect(worstDifference(fromPipe, fromMesh), 'the pass culls the same side of both').toBeLessThanOrEqual(1);

        view3d.destroy({ children: true, geometry: true, material: true });
        pipeMaterial.destroy();
      } finally {
        app.destroy();
      }
    });

    it('draws the merged form from the row its fetch sets in vMaterialIndex, as the direct form draws', async () => {
      const app = await getApp<Renderer>({
        id: `compile-material-shader-merged-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const filler = new Material3D({ baseColor: 0x00ff00 });
        (app.renderer as WebGLRenderer | WebGPURenderer).material3d.materialStoreBuffer.register(filler);

        const texture = checkerTexture();
        const material = new Material3D({ baseColor: 0xc08040, baseColorTexture: texture, roughness: 0.4 });
        const pipe = new MaterialQuadPipe(material);
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        view3d.root.addChild(new AmbientLight({ intensity: 0.5 }), new DirectionalLight({ intensity: 3 }));
        view3d.camera.position.set(0, 0, 4);
        app.stage.addChild(view3d);

        const direct = (await renderFrame(app)).slice();
        pipe.form = 'merged';
        const merged = (await renderFrame(app)).slice();
        const lit = direct.reduce((count, value, i) => count + (i % 4 === 3 && value > 0 ? 1 : 0), 0);

        expect(material.materialIndex, "a row past the filler's, so an unset vMaterialIndex shows").toBeGreaterThan(0);
        expect(lit, 'the quad covers part of the view').toBeGreaterThan(SIZE * 4);
        expect(worstDifference(merged, direct), 'the merged form reads the same row').toBeLessThanOrEqual(1);

        view3d.destroy({ children: true });
        material.destroy();
        filler.destroy();
        texture.destroy(true);
      } finally {
        app.destroy();
      }
    });
  });
}
