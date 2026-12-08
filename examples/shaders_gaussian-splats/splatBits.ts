/**
 * The splats' shader: one square per splat, stretched on screen to the ellipse its covariance projects to
 *
 * `compileViewShader` compiles it, so it reads the view's `global` group and the pass's `camera` group without
 * declaring them. The vertex stage reads its splat through the sorted order, by instance, and does all the maths; the
 * fragment stage only fades each square into its Gaussian. WebGPU reads the splats and the order from storage buffers,
 * WebGL from two integer textures, so the maths is written twice, once in each language.
 */

import type { ShaderBit, ShaderBitTemplate } from '@pixi/3d';

import { COVARIANCE_SCALE } from './GaussianSplats3D';

/** Must match the eight words `SplatData` describes, and the struct in splatSort.ts */
const SPLAT_STRUCT = { centre: 'vec3<f32>', color: 'u32', covariance: 'vec3<u32>', spare: 'u32' } as const;

/** Texels a row of WebGL's two textures: a splat is two texels of the splat texture, and one of the order texture */
export const SPLAT_TEXTURE_WIDTH = 2048;

/** Must match the uniform group `SplatDrawGpu` and `SplatDrawGl` build */
const splatUniforms = { uModel: 'mat4x4<f32>', uSplatScale: 'f32' } as const;

/** What the draw reads that is the splats' own: the square's corner, and a group named `splats` */
export const splatBitGpu: ShaderBit = {
  name: 'gaussianSplats',
  attributes: { aPosition: 'float32x2' },
  interStage: { vCorner: 'vec2<f32>', vColor: 'vec4<f32>' },
  structs: { Splat: SPLAT_STRUCT },
  bindings: {
    splats: {
      ...splatUniforms,
      uSplats: { type: 'storage<Splat>', visibility: 'vertex' },
      uSplatOrder: { type: 'storage<u32>', visibility: 'vertex' },
    },
  },
};

/** `splatBitGpu` on WebGL, which has no storage buffers: the splats and the order are integer textures */
export const splatBitGl: ShaderBit = {
  name: 'gaussianSplatsGl',
  attributes: { aPosition: 'float32x2' },
  interStage: { vCorner: 'vec2<f32>', vColor: 'vec4<f32>' },
  bindings: { splats: { ...splatUniforms, uSplats: 'texture_2d<u32>', uSplatOrder: 'texture_2d<u32>' } },
};

/**
 * The corners are at plus and minus 2, and a corner `c` is `c` times the root of twice the variance along its axis, so
 * the Gaussian at a fragment is `exp(-dot(c, c))`, cut off at the circle of radius 2.
 *
 * `camera.uFrameSize`, the target's size in pixels, is in the camera group with the matrices, so every camera of the
 * frame reads its own; a uniform of the pipe's own would hold the last camera's size by the time the draws run.
 */
export const splatTemplate: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera', 'splats'],
  gpu: /* wgsl */ `
    {{header}}

    @vertex
    fn mainVertex(input: VertexInput, @builtin(instance_index) instance: u32) -> VertexOutput {
      var output: VertexOutput;
      let splat = uSplats[uSplatOrder[instance]];
      let model = splats.uModel;
      let viewPosition = camera.uViewMatrix * (model * vec4<f32>(splat.centre, 1.0));
      let p = camera.uProjectionMatrix;
      let clip = p * viewPosition;
      let ndc = clamp(clip.xy / clip.w, vec2<f32>(-1.3), vec2<f32>(1.3));
      let halfFrame = camera.uFrameSize * 0.5;

      // How a step in view space moves the centre on screen, in pixels, read off the projection itself, so a flipped,
      // remapped or jittered projection needs no case of its own.
      let lastRow = vec3<f32>(p[0][3], p[1][3], p[2][3]);
      let acrossX = (vec3<f32>(p[0][0], p[1][0], p[2][0]) - ndc.x * lastRow) * (halfFrame.x / clip.w);
      let acrossY = (vec3<f32>(p[0][1], p[1][1], p[2][1]) - ndc.y * lastRow) * (halfFrame.y / clip.w);

      // The same two steps in the cloud's own space, where the covariance is.
      let view = camera.uViewMatrix;
      let viewFromLocal = mat3x3<f32>(view[0].xyz, view[1].xyz, view[2].xyz)
        * mat3x3<f32>(model[0].xyz, model[1].xyz, model[2].xyz);
      let localX = acrossX * viewFromLocal;
      let localY = acrossY * viewFromLocal;

      let xxXy = unpack2x16float(splat.covariance.x);
      let xzYy = unpack2x16float(splat.covariance.y);
      let yzZz = unpack2x16float(splat.covariance.z);
      let covariance = mat3x3<f32>(
        xxXy.x, xxXy.y, xzYy.x,
        xxXy.y, xzYy.y, yzZz.x,
        xzYy.x, yzZz.x, yzZz.y
      );

      // The footprint on screen, a 2 by 2 covariance in pixels, plus 0.3 so no splat is thinner than a pixel.
      let size = splats.uSplatScale * splats.uSplatScale / ${COVARIANCE_SCALE.toFixed(1)};
      let a = dot(localX, covariance * localX) * size + 0.3;
      let b = dot(localX, covariance * localY) * size;
      let c = dot(localY, covariance * localY) * size + 0.3;

      let middle = 0.5 * (a + c);
      let spread = length(vec2<f32>(0.5 * (a - c), b));
      // Either form is the long axis; the one picked is zero only for a round splat, which the nudge turns to x.
      let longAxis = normalize(select(vec2<f32>(b, middle + spread - a), vec2<f32>(middle + spread - c, b), a >= c)
        + vec2<f32>(1e-9, 0.0));
      let longReach = min(sqrt(2.0 * (middle + spread)), 1024.0);
      let shortReach = min(sqrt(2.0 * max(middle - spread, 0.1)), 1024.0);
      let offset = input.aPosition.x * longReach * longAxis
        + input.aPosition.y * shortReach * vec2<f32>(-longAxis.y, longAxis.x);

      // The depth of the splat's nearest point, its reach towards the camera, never more than half way there, so a
      // petal lying on the floor passes the depth test across its whole face.
      let reach = min(2.0 * longReach * clip.w / (abs(p[1][1]) * halfFrame.y), 0.5 * clip.w);
      let nearest = p * vec4<f32>(viewPosition.xy, viewPosition.z + reach, 1.0);

      output.position = vec4<f32>(clip.xy + offset / halfFrame * clip.w, nearest.z / nearest.w * clip.w, clip.w);
      output.vCorner = input.aPosition;

      // Fog by the centre's depth. The colour is as the screen shows it and the fog's colour is linear light, so the
      // mix happens in linear light, as a mesh's does, and goes back. The far distance stays 0 until the view has fog.
      let color = unpack4x8unorm(splat.color);
      let fogFar = global.uFogParams.y;
      let fog = select(0.0, smoothstep(global.uFogParams.x, fogFar, -viewPosition.z), fogFar > 0.0);
      let fogged = pow(mix(pow(color.rgb, vec3<f32>(2.2)), global.uFogColor, fog), vec3<f32>(1.0 / 2.2));

      output.vColor = vec4<f32>(fogged, color.a);
      return output;
    }

    @fragment
    fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
      let falloff = dot(input.vCorner, input.vCorner);
      if (falloff > 4.0) {
        discard;
      }
      let alpha = input.vColor.a * exp(-falloff);
      return vec4<f32>(input.vColor.rgb * alpha, alpha);
    }`,
  gl: {
    vertex: /* glsl */ `#version 300 es
      {{header}}

      const int WIDTH = ${SPLAT_TEXTURE_WIDTH};

      void main() {
        int index = int(texelFetch(uSplatOrder, ivec2(gl_InstanceID % WIDTH, gl_InstanceID / WIDTH), 0).r);
        ivec2 texel = ivec2(index * 2 % WIDTH, index * 2 / WIDTH);
        uvec4 head = texelFetch(uSplats, texel, 0);
        uvec4 tail = texelFetch(uSplats, texel + ivec2(1, 0), 0);
        vec4 viewPosition = uViewMatrix * (uModel * vec4(uintBitsToFloat(head.xyz), 1.0));
        mat4 p = uProjectionMatrix;
        vec4 clip = p * viewPosition;
        vec2 ndc = clamp(clip.xy / clip.w, vec2(-1.3), vec2(1.3));
        vec2 halfFrame = uFrameSize * 0.5;

        vec3 lastRow = vec3(p[0][3], p[1][3], p[2][3]);
        vec3 acrossX = (vec3(p[0][0], p[1][0], p[2][0]) - ndc.x * lastRow) * (halfFrame.x / clip.w);
        vec3 acrossY = (vec3(p[0][1], p[1][1], p[2][1]) - ndc.y * lastRow) * (halfFrame.y / clip.w);
        mat3 viewFromLocal = mat3(uViewMatrix) * mat3(uModel);
        vec3 localX = acrossX * viewFromLocal;
        vec3 localY = acrossY * viewFromLocal;

        vec2 xxXy = unpackHalf2x16(tail.x);
        vec2 xzYy = unpackHalf2x16(tail.y);
        vec2 yzZz = unpackHalf2x16(tail.z);
        mat3 covariance = mat3(xxXy.x, xxXy.y, xzYy.x, xxXy.y, xzYy.y, yzZz.x, xzYy.x, yzZz.x, yzZz.y);

        float size = uSplatScale * uSplatScale / ${COVARIANCE_SCALE.toFixed(1)};
        float a = dot(localX, covariance * localX) * size + 0.3;
        float b = dot(localX, covariance * localY) * size;
        float c = dot(localY, covariance * localY) * size + 0.3;

        float middle = 0.5 * (a + c);
        float spread = length(vec2(0.5 * (a - c), b));
        vec2 towards = a >= c ? vec2(middle + spread - c, b) : vec2(b, middle + spread - a);
        vec2 longAxis = normalize(towards + vec2(1e-9, 0.0));
        float longReach = min(sqrt(2.0 * (middle + spread)), 1024.0);
        float shortReach = min(sqrt(2.0 * max(middle - spread, 0.1)), 1024.0);
        vec2 offset = aPosition.x * longReach * longAxis + aPosition.y * shortReach * vec2(-longAxis.y, longAxis.x);

        float reach = min(2.0 * longReach * clip.w / (abs(p[1][1]) * halfFrame.y), 0.5 * clip.w);
        vec4 nearest = p * vec4(viewPosition.xy, viewPosition.z + reach, 1.0);

        gl_Position = vec4(clip.xy + offset / halfFrame * clip.w, nearest.z / nearest.w * clip.w, clip.w);
        vCorner = aPosition;

        vec4 color = vec4((uvec4(head.w) >> uvec4(0u, 8u, 16u, 24u)) & 0xffu) / 255.0;
        float fog = uFogParams.y > 0.0 ? smoothstep(uFogParams.x, uFogParams.y, -viewPosition.z) : 0.0;

        vColor = vec4(pow(mix(pow(color.rgb, vec3(2.2)), uFogColor, fog), vec3(1.0 / 2.2)), color.a);
      }`,
    fragment: /* glsl */ `#version 300 es
      {{header}}

      out vec4 fragColor;

      void main() {
        float falloff = dot(vCorner, vCorner);
        if (falloff > 4.0) discard;
        float alpha = vColor.a * exp(-falloff);
        fragColor = vec4(vColor.rgb * alpha, alpha);
      }`,
  },
};
