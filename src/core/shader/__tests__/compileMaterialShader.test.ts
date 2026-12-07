import { getApp, renderFrame } from '@test-utils';
import { BindGroup, BufferImageSource, Geometry, Texture, UniformGroup } from 'pixi.js';
import type { Renderer, Shader } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDraw } from '~/core/DrawPipe';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { RenderSession } from '~/core/render-passes/RenderSession';
import type { MaterialShaderInputs } from '~/core/shader/MaterialShaderInputs';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { Geometry3D } from '~/geometry/Geometry3D';
import type { BaseMaterial3D } from '~/materials/BaseMaterial3D';
import { Material3D } from '~/materials/pbr/Material3D';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;

const POSITIONS = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
const NORMALS = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
const UVS = [0, 1, 1, 1, 1, 0, 0, 0];
const INDICES = [0, 1, 2, 0, 2, 3];

const TILT = 0.5;

const quadBit: ShaderBit = {
  name: 'compileMaterialShaderTestQuad',
  attributes: { aPosition: 'float32x3' },
  bindings: { pipe: { uQuadMatrix: 'mat4x4<f32>' } },
  gpu: {
    vertex: {
      source: /* wgsl */ `
        @vertex
        fn mainVertex(input: VertexInput) -> VertexOutput {
          var output: VertexOutput;

          var position = vec4<f32>(input.aPosition, 1.0);
          var normal = vec3<f32>(0.0);
          var tangent = vec3<f32>(0.0);
          var uv = vec2<f32>(0.0);
          var modelMatrix = pipe.uQuadMatrix;

          {{vertexInput}}
          {{vertexBeforeTransform}}

          var worldPosition = modelMatrix * position;
          let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
          var worldNormal = modelMatrix3 * normal;
          var clipPosition = camera.uViewProjectionMatrix * worldPosition;

          {{vertexAfterTransform}}
          {{vertexEnd}}

          output.position = clipPosition;
          output.vPosition = worldPosition.xyz;
          output.vNormal = worldNormal;
          output.vUV = uv;

          return output;
        }
      `,
    },
  },
  gl: {
    vertex: {
      source: /* glsl */ `
        void main() {
          vec4 position = vec4(aPosition, 1.0);
          vec3 normal = vec3(0.0);
          vec3 tangent = vec3(0.0);
          vec2 uv = vec2(0.0);
          mat4 modelMatrix = uQuadMatrix;

          {{input}}
          {{storeAccess}}
          {{beforeTransform}}

          vec4 worldPosition = modelMatrix * position;
          mat3 modelMatrix3 = mat3(modelMatrix);
          vec3 worldNormal = modelMatrix3 * normal;
          gl_Position = uViewProjectionMatrix * worldPosition;

          {{afterTransform}}
          {{end}}

          vPosition = worldPosition.xyz;
          vNormal = worldNormal;
          vUV = uv;
        }
      `,
    },
  },
};

const quadBits = [quadBit];
const quadInputs: MaterialShaderInputs = { normal: true, uv: 'float32x2' };

class MaterialQuadPipe implements DrawPipe {
  public readonly modes = DrawModeBit.SHADED;
  public enabled = true;

  private readonly _geometry = new Geometry({
    attributes: {
      aPosition: { buffer: POSITIONS, format: 'float32x3' },
      aNormal: { buffer: NORMALS, format: 'float32x3' },
      aUV: { buffer: UVS, format: 'float32x2' },
    },
    indexBuffer: INDICES,
  });

  private readonly _bindGroup = new BindGroup({
    pipe: new UniformGroup({
      uQuadMatrix: { value: new Float32Array(new Matrix4().makeRotationY(TILT).elements), type: 'mat4x4<f32>' },
    }),
  });

  private _shader: Shader | null = null;

  constructor(private readonly _material: BaseMaterial3D) {}

  public onShaderSettingsChanged(): void {
    this._shader = null;
  }

  public hasDraws(passBit: number): boolean {
    return this.enabled && passBit === RenderPassBit.OPAQUE;
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (!this.enabled || draw.passBit !== RenderPassBit.OPAQUE) return;

    const material = this._material;
    const material3d = session.renderer.material3d;
    const shader = (this._shader ??= material3d.compileMaterialShader(
      material,
      draw.passBit,
      session,
      quadBits,
      quadInputs,
    ));

    material3d.bindMaterial(shader, material);
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    shader.groups[2] = this._bindGroup;
    session.renderer.encoder.draw({ geometry: this._geometry, shader, state: material.state });
  }

  public renderableCount(): number {
    return 0;
  }

  public renderableBounds(): void {}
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

function worstDifference(a: Uint8ClampedArray | Uint8Array, b: Uint8ClampedArray | Uint8Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));

  return worst;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`material3d.compileMaterialShader (${preference})`, () => {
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
  });
}
