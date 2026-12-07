import type { ShaderBit } from '../../shader/ShaderBit';

/**
 * The GLSL twin of `meshPipeVertexBitGpu`, which fills the `{{source}}` hole of the vertex template in
 * `MaterialSystemGl`, so bits see the same locals in the same slots; `instanceFetchBitGl` sets `modelMatrix` in the
 * `input` slot. The world normal divides by each column's squared length, exact for rotation and scale and cheaper
 * than an inverse
 * @internal
 */
export const meshPipeVertexBitGl: ShaderBit = {
  name: 'meshPipeVertexGl',
  gl: {
    vertex: {
      source: `void main() {
  mat4 modelMatrix;

  vec4 position;
  vec3 normal = vec3(0.0, 0.0, 1.0);
  vec3 tangent = vec3(0.0);
  vec2 uv = vec2(0.0);

  {{input}}

  {{storeAccess}}

  {{beforeTransform}}

  vec4 worldPosition = modelMatrix * position;
  mat3 modelMatrix3 = mat3(modelMatrix);

  vec3 normalScale = 1.0 / vec3(
    dot(modelMatrix3[0], modelMatrix3[0]),
    dot(modelMatrix3[1], modelMatrix3[1]),
    dot(modelMatrix3[2], modelMatrix3[2])
  );
  vec3 worldNormal = modelMatrix3 * (normal * normalScale);
  gl_Position = uViewProjectionMatrix * worldPosition;

  {{afterTransform}}

  {{end}}

  vPosition = worldPosition.xyz;
  vNormal   = worldNormal;
  vUV       = uv;
}`,
    },
  },
};
