/**
 * The pipe this example teaches: a grid of lines on the ground, drawn beside the view's meshes
 *
 * A `DrawPipe` is a source of draws that isn't a mesh. It brings its own geometry and shader, and the view calls it
 * from inside its own passes, where the pass's colour and depth are already bound. So `draw` only binds its shader's
 * groups and draws with pixi's `renderer.encoder`.
 *
 * The shader comes from `renderer.material3d.compileViewShader`, the engine's own compiler. It adds the `global` and
 * `camera` bind groups, so the code at the bottom of this file reads the camera's matrix and declares no camera. Every `draw` call brings its
 * pass's camera, and binding that camera's group is what lets one pipe draw from any camera in the frame.
 *
 * One thing keeps it this small: it writes its colour as the screen shows it, which holds until the view has a
 * `'beforeToneMapping'` effect.
 */

import { DrawModeBit, RenderPassBit } from '@pixi/3d';
import type { DrawPipe, PipeDraw, RenderSession, ShaderBit, ShaderBitTemplate } from '@pixi/3d';
import { BindGroup, Color, Geometry, State, UniformGroup } from 'pixi.js';
import type { ColorSource, Shader } from 'pixi.js';

export interface GridPipeOptions {
  /** Side of the grid, in world units */
  size: number;
  /** How many cells each side is cut into */
  cells: number;
  /** The colour of every line */
  color: ColorSource;
}

/** Draws a square grid of lines on the plane y = 0, centred on the origin */
export class GridPipe implements DrawPipe {
  /**
   * `SHADED` is a pass that draws colour and depth, as the opaque pass does. Without `DEPTH`, no shadow map calls
   * this pipe, so the grid casts no shadow.
   */
  public readonly modes = DrawModeBit.SHADED;

  /** `false` takes the grid out of the frame; a view's pipes are fixed when it is made, so this is how one turns off */
  public enabled = true;

  private readonly _geometry: Geometry;

  private readonly _uniforms = new UniformGroup({
    uColor: { value: new Float32Array(3), type: 'vec3<f32>' },
  });

  /** The grid's own bind group, keyed by the name `gridBit` and `gridTemplate` give it */
  private readonly _bindGroup = new BindGroup({ grid: this._uniforms });

  private readonly _state = new State();

  /** Compiled on the first draw, for the renderer that draws it */
  private _shader: Shader | null = null;

  constructor({ size, cells, color }: GridPipeOptions) {
    this._geometry = new Geometry({
      attributes: { aPosition: { buffer: gridLines(size, cells), format: 'float32x3' } },
      topology: 'line-list',
    });

    // The depth test is what lets a mesh in front hide a line: the pass's depth buffer already holds the meshes.
    this._state.depthTest = true;
    this._state.blend = false;
    this._state.culling = false;

    this.color = color;
  }

  /** The colour of every line */
  public get color(): number {
    return Color.shared.setValue(this._uniforms.uniforms.uColor).toNumber();
  }

  public set color(value: ColorSource) {
    Color.shared.setValue(value).toRgbArray(this._uniforms.uniforms.uColor);
  }

  /** A pass asks this to decide whether it runs; the grid is in the opaque pass, with the solid meshes */
  public hasDraws(passBit: number): boolean {
    return this.enabled && passBit === RenderPassBit.OPAQUE;
  }

  /** Every forward pass calls this, whatever `hasDraws` answered, so it checks the pass again */
  public draw(draw: PipeDraw, session: RenderSession): void {
    if (!this.enabled || draw.passBit !== RenderPassBit.OPAQUE) return;

    const shader = (this._shader ??= session.renderer.material3d.compileViewShader([gridBit], gridTemplate));

    // The first two groups are the engine's: the view's values, then this pass's camera. The third is the grid's.
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    shader.groups[2] = this._bindGroup;

    session.renderer.encoder.draw({ geometry: this._geometry, shader, state: this._state });
  }

  /** Only a directional light's shadow fit asks, and the grid casts no shadow */
  public renderableCount(): number {
    return 0;
  }

  /** Only a directional light's shadow fit asks, and the grid casts no shadow */
  public renderableBounds(): void {}
}

/** Two ends for each line: `cells + 1` lines along x and as many along z */
function gridLines(size: number, cells: number): Float32Array {
  const half = size / 2;
  const positions = new Float32Array((cells + 1) * 12);

  for (let i = 0; i <= cells; i++) {
    const at = -half + (size * i) / cells;

    positions.set([at, 0, -half, at, 0, half, -half, 0, at, half, 0, at], i * 12);
  }

  return positions;
}

/** What the shader reads that is the grid's own: one attribute and one uniform, in a bind group named `grid` */
const gridBit: ShaderBit = {
  name: 'grid',
  attributes: { aPosition: 'float32x3' },
  bindings: { grid: { uColor: 'vec3<f32>' } },
};

/**
 * The shader's entry points, in both languages. `{{header}}` is where the compiler writes every declaration: the
 * attribute and the `grid` group from `gridBit`, and the engine's `global` and `camera` groups, which the template
 * lists first. WGSL reads the camera as `camera.uViewProjectionMatrix`, and GLSL as `uViewProjectionMatrix`.
 */
const gridTemplate: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera', 'grid'],
  gpu: /* wgsl */ `
    {{header}}

    @vertex
    fn mainVertex(input: VertexInput) -> VertexOutput {
      var output: VertexOutput;
      output.position = camera.uViewProjectionMatrix * vec4<f32>(input.aPosition, 1.0);
      return output;
    }

    @fragment
    fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
      return vec4<f32>(grid.uColor, 1.0);
    }`,
  gl: {
    vertex: /* glsl */ `#version 300 es
      {{header}}

      void main() {
        gl_Position = uViewProjectionMatrix * vec4(aPosition, 1.0);
      }`,
    fragment: /* glsl */ `#version 300 es
      {{header}}

      out vec4 fragColor;

      void main() {
        fragColor = vec4(uColor, 1.0);
      }`,
  },
};
