/** Baked windows, neon and rooftop finishes. One atlas keeps the whole city in one material. */
import { CanvasSource, Texture } from 'pixi.js';

import { wordmarkSvg } from '../../../examples/shared/theme/wordmark';

export function randomStream(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// The first eight tiles hold full-height facades. The other eight hold solid finishes and signage.
export const paint = {
  steel: 8,
  roof: 9,
  ink: 10,
  amber: 11,
  ice: 12,
  rose: 13,
  red: 14,
  sign: 15,
  paving: 16,
  lobby: 17,
  door: 18,
  marquee: 19,
};
// Small, non-emissive swatches in the atlas gutter for cars, clothing and foliage.
export const enamel = {
  rubber: 24,
  glass: 25,
  chrome: 26,
  ochre: 27,
  blue: 28,
  coral: 29,
  teal: 30,
  pearl: 31,
  plum: 32,
  skin: 33,
  tan: 34,
  copper: 35,
  jade: 36,
  leaves: 37,
  berry: 38,
  blossom: 39,
};
const SWATCHES = [
  '#09091a',
  '#142545',
  '#8383a8',
  '#ba701a',
  '#38529a',
  '#ae2854',
  '#168181',
  '#b5b3b2',
  '#612e6d',
  '#b57965',
  '#844443',
  '#975532',
  '#105354',
  '#2e8878',
  '#8c245e',
  '#c24e80',
];
const TILE = 512;
const GLASS = ['#67547c', '#31638b', '#934b68', '#3c4873', '#3e7294', '#593e73', '#c26a79', '#383a61'];
const LAMPS = ['#ffd998', '#fff5ca', '#ff9774', '#87edff', '#51bcff', '#ffe6bb'];

export async function createAtlas(): Promise<Texture> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TILE * 4;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('The city needs a canvas for its atlas');
  const rand = randomStream(4837);
  const logo = new Image();
  logo.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(wordmarkSvg('#fff2df', '#eb4e8c'));
  await logo.decode();

  for (let tile = 0; tile < 16; tile++) {
    ctx.setTransform(1, 0, 0, 1, (tile % 4) * TILE, Math.floor(tile / 4) * TILE);
    if (tile >= 8) {
      ctx.fillStyle = ['#383755', '#4f4267', '#151931', '#ffbc58', '#6cffff', '#ff426f', '#aa293d', '#df095a'][
        tile - 8
      ];
      ctx.fillRect(0, 0, TILE, TILE);
      if (tile === paint.steel) paintPromenade(ctx);
      else if (tile < paint.sign) paintShop(ctx, tile);
      if (tile === paint.sign) ctx.drawImage(logo, 38, 46, 436, 420);
      continue;
    }
    const sky = ctx.createLinearGradient(0, 0, 0, TILE);
    sky.addColorStop(0, GLASS[tile]);
    sky.addColorStop(0.52, '#212648');
    sky.addColorStop(1, '#101328');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, TILE, TILE);
    // Eight bays by sixteen storeys. Keep every sill level with the projecting slab in the geometry.
    const size = TILE * 0.956;
    ctx.translate(TILE * 0.022, TILE * 0.022);
    ctx.scale(size / 512, size / 512);
    for (let y = 0; y < 512; y += 32) {
      const strip = rand() < 0.13;
      const lamp = LAMPS[Math.floor(rand() * LAMPS.length)];
      ctx.fillStyle = '#0c1228a8';
      ctx.fillRect(0, y, 512, 6);
      for (let x = 0; x < 512; x += 64) {
        for (let pane = 0; pane < 2; pane++) {
          const left = x + pane * 30 + 3;
          const lit = strip || rand() < (tile % 3 === 0 ? 0.42 : 0.235);
          ctx.fillStyle = lit ? lamp : rand() < 0.5 ? '#061124' : '#87b0e8';
          ctx.globalAlpha = lit ? 0.55 + rand() * 0.45 : 0.06 + rand() * 0.32;
          ctx.fillRect(left, y + 7, 28, 21);
          ctx.globalAlpha = 1;
          ctx.fillStyle = lit ? '#3016344d' : '#0d16323b';
          ctx.fillRect(left, y + 8, 28, Math.floor(rand() * 11));
          ctx.fillStyle = '#120c2a70';
          ctx.fillRect(left, y + 24, 28, 4);
          if (rand() < 0.5) ctx.fillRect(left + 5, y + 19, 9, 6);
        }
        ctx.fillStyle = '#111837c9';
        ctx.fillRect(x, y, 2, 32);
        ctx.fillRect(x, y + 13, 64, 1);
        ctx.fillStyle = '#ffddd933';
        ctx.fillRect(x + 2, y, 1, 32);
      }
    }
  }
  ctx.resetTransform();
  for (const [i, color] of SWATCHES.entries()) {
    ctx.fillStyle = color;
    ctx.fillRect(i * 24, 2 * TILE + TILE - 24, 24, 24);
  }
  return new Texture({ source: new CanvasSource({ resource: canvas, autoGenerateMipmaps: true, maxAnisotropy: 4 }) });
}

// Steel samples a single texel in the corner. The rest of its tile fits a twelve-metre stretch of pavement.
function paintPromenade(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.translate(32, 32);
  ctx.scale(448 / 600, 448 / 1200);
  ctx.fillStyle = '#191931';
  ctx.fillRect(0, 0, 600, 1200);
  const rand = randomStream(383);
  for (let row = 0; row < 12; row++) {
    for (let col = 0; col < 6; col++) {
      ctx.fillStyle = ['#363554', '#38375b', '#393859', '#343450'][Math.floor(rand() * 4)];
      ctx.fillRect(col * 100 + 1, row * 100 + 1, 98, 98);
      ctx.fillStyle = '#514b70';
      ctx.fillRect(col * 100 + 1, row * 100 + 1, 98, 1);
    }
  }
  for (const x of [24, 576]) {
    ctx.fillStyle = '#191a30';
    ctx.fillRect(x - 9, 0, 18, 1200);
    for (let y = 0; y < 1200; y += 100) {
      ctx.fillStyle = '#8881a5';
      ctx.fillRect(x - 3, y + 1, 6, 98);
    }
    for (const y of [0, 1200]) {
      const pool = ctx.createRadialGradient(x, y, 0, x, y, 340);
      pool.addColorStop(0, '#ffbe7299');
      pool.addColorStop(1, '#ec765500');
      ctx.fillStyle = pool;
      ctx.fillRect(0, 0, 600, 1200);
    }
  }
  ctx.restore();
}

// The door, shop recess and four enamel signs occupy the centres of the remaining solid tiles.
function paintShop(ctx: CanvasRenderingContext2D, tile: number) {
  ctx.save();
  ctx.translate(32, 32);
  ctx.beginPath();
  ctx.rect(0, 0, 448, 448);
  ctx.clip();
  if (tile >= paint.amber) {
    const i = tile - paint.amber;
    const color = ['#ffda95', '#99faff', '#ff87a5', '#fff0ce'][i];
    ctx.fillStyle = ['#542c3b', '#153553', '#531a47', '#8e293a'][i];
    ctx.fillRect(0, 0, 448, 448);
    ctx.scale(1, 4);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.strokeRect(6, 5, 436, 102);
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.font = 'bold 78px sans-serif';
    ctx.fillText(['S O R A', 'N O V A', 'L U M A', 'P I E R   9'][i], 224, 84, 390);
  } else {
    const glass = ctx.createLinearGradient(0, 0, 0, 448);
    glass.addColorStop(0, '#17152d');
    glass.addColorStop(0.45, tile === paint.ink ? '#35547a' : '#925976');
    glass.addColorStop(1, '#13142c');
    ctx.fillStyle = glass;
    ctx.fillRect(0, 0, 448, 448);
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = '#19183299';
      ctx.fillRect(i * 56, 0, 4, 448);
      ctx.fillStyle = '#f5b0a639';
      ctx.fillRect(i * 56 + 4, 0, 2, 448);
    }
    if (tile === paint.roof) {
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = '#ffbf83';
        ctx.fillRect(i * 140 + 28, 42, 110, 6);
        ctx.fillStyle = '#e2a5857a';
        for (let j = 0; j < 8; j++) ctx.fillRect(i * 140 + 29, 62 + 13 * j, 108, 6);
      }
    }
    ctx.fillStyle = '#97ddff17';
    for (const x of [45, 140, 177, 398]) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 31, 0);
      ctx.lineTo(x - 159, 448);
      ctx.lineTo(x - 190, 448);
      ctx.fill();
    }
  }
  ctx.restore();
}
