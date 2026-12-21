import type { ShaderBit } from './ShaderBit';
import { resolveBindGroups } from './ShaderBitTemplate';
import type { ResolvedBindGroup, ShaderBitTemplate } from './ShaderBitTemplate';

/** For each name, the first bit with each distinct code; a bit's index here is its key's version */
const registry = new Map<string, ShaderBit[]>();

/** Leaves out the `_` fields stamped on a bit, which differ between a keyed bit and its copy */
function contentSnapshot(bit: ShaderBit): string {
  return (bit._contentSnapshot ??= JSON.stringify(bit, (key, value) => (key.startsWith('_') ? undefined : value)));
}

function claimKey(bit: ShaderBit): string {
  const versions = registry.get(bit.name);

  if (!versions) {
    registry.set(bit.name, [bit]);

    return bit.name;
  }

  const snapshot = contentSnapshot(bit);
  let version = versions.findIndex((other) => contentSnapshot(other) === snapshot);
  if (version === -1) version = versions.push(bit) - 1;

  return version === 0 ? bit.name : `${bit.name}:v${version + 1}`;
}

/**
 * Stands for `bit` in every shader cache key in place of its name, which a bit with other code can share,
 * such as the same bit edited by a hot reload; a copy with the same code gets the same key
 * @internal
 */
export function bitKey(bit: ShaderBit): string {
  return (bit._key ??= claimKey(bit));
}

/** In the order a mesh draw binds them, which `PIPE_GROUP` and `MATERIAL_GROUP` index */
const ENGINE_BIND_GROUPS: readonly ResolvedBindGroup[] = [
  { name: 'global', ubo: true },
  { name: 'camera', ubo: false },
  { name: 'pipe', ubo: false },
  { name: 'batch', ubo: false },
];

/**
 * Where a mesh draw binds the mesh draw path's stores, the index of `'pipe'` in `ENGINE_BIND_GROUPS`
 * @internal
 */
export const PIPE_GROUP = 2;

/**
 * Where a mesh draw binds its material, the index of `'batch'` in `ENGINE_BIND_GROUPS`; it comes last
 * because a draw that reads no material binds nothing there, and a layout can't skip a group
 * @internal
 */
export const MATERIAL_GROUP = 3;

function templateEntry(group: ResolvedBindGroup): string {
  return group.ubo ? `\`{ name: '${group.name}', ubo: true }\`` : `\`'${group.name}'\``;
}

/**
 * Throws, naming the fix, where a template and its bits disagree about the engine's bind groups;
 * each case otherwise fails later with an error that names nothing
 * @internal
 */
export function assertBindGroups(bits: readonly ShaderBit[], template: ShaderBitTemplate): void {
  const groups = resolveBindGroups(template);

  for (const engineGroup of ENGINE_BIND_GROUPS) {
    const { name, ubo } = engineGroup;
    const listed = groups.find((group) => group.name === name);
    const declaredBy = bits.find((bit) => bit.bindings?.[name]);

    if (declaredBy && !listed) {
      throw new Error(
        `The shader bit '${declaredBy.name}' declares the '${name}' bind group, but the shader template ` +
          `doesn't list it. Add ${templateEntry(engineGroup)} to the template's \`bindGroups\`. The engine ` +
          `binds its groups by index, so list them in the order ${ENGINE_BIND_GROUPS.map(templateEntry).join(', ')}.`,
      );
    }
    if (name === 'camera' && listed && !declaredBy) {
      throw new Error(
        "The shader template lists a 'camera' bind group but no bit declares it. " +
          'Leave `includeCamera` on (the default), or list `cameraBit` in the descriptor.',
      );
    }
    if (listed && listed.ubo !== ubo) {
      throw new Error(
        `The shader template lists the '${name}' bind group ${ubo ? 'without' : 'with'} \`ubo: true\`. ` +
          `List it as ${templateEntry(engineGroup)} in \`bindGroups\`, because the engine binds '${name}' as ` +
          `${ubo ? 'one uniform block' : 'plain uniforms'} on WebGL.`,
      );
    }
  }
}
