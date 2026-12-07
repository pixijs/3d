/** The props the grass lesson stands on: the blade texture, a pointed blade in alpha that the mask cuts out */

import { BufferImageSource, Texture } from 'pixi.js';

import { CLAY } from '../shared/theme/palette';

/** Wide enough for a clean point and tall enough for a smooth taper; nearest-sized texels would show as steps */
const BLADE_TEXTURE_WIDTH = 16;
const BLADE_TEXTURE_HEIGHT = 64;
/** How fast a blade narrows towards its tip: under 1 keeps it full near the root and sharp at the point */
const TAPER = 0.6;

/** Splits a 0xrrggbb colour into its three bytes */
function channels(color: number): [number, number, number] {
  return [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff];
}

/**
 * A blade drawn into a small texture: purple at the root and lilac at the tip, opaque inside the blade's outline and
 * clear black outside it. The texture's top row is the blade's tip.
 */
export function createBladeTexture(): Texture {
  const pixels = new Uint8Array(BLADE_TEXTURE_WIDTH * BLADE_TEXTURE_HEIGHT * 4);
  const root = channels(CLAY.purple);
  const tip = channels(CLAY.lilac);

  for (let y = 0; y < BLADE_TEXTURE_HEIGHT; y++) {
    const up = 1 - y / (BLADE_TEXTURE_HEIGHT - 1);
    const halfWidth = Math.pow(1 - up, TAPER);

    for (let x = 0; x < BLADE_TEXTURE_WIDTH; x++) {
      const across = Math.abs((x + 0.5) / BLADE_TEXTURE_WIDTH - 0.5) * 2;
      const i = (y * BLADE_TEXTURE_WIDTH + x) * 4;

      if (across >= halfWidth) continue;
      for (let c = 0; c < 3; c++) pixels[i + c] = root[c] + (tip[c] - root[c]) * up;
      pixels[i + 3] = 255;
    }
  }

  return new Texture({
    source: new BufferImageSource({
      resource: pixels,
      width: BLADE_TEXTURE_WIDTH,
      height: BLADE_TEXTURE_HEIGHT,
      format: 'rgba8unorm',
      // Clear texels are black, so the data is already premultiplied. Straight alpha would draw differently on each
      // backend: WebGL premultiplies a buffer as it uploads it and WebGPU doesn't, and the material divides by alpha.
      alphaMode: 'premultiplied-alpha',
    }),
  });
}
