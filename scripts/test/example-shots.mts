/**
 * Visual tests for the examples: `npm run test:example-shots [-- <id>…] [--update] [--renderer webgl|webgpu]
 * [--workers <n>]`.
 *
 * Opens every `examples/<id>/index.ts` in the playground's scene frame, on WebGPU and on WebGL, in the theme the
 * example opens on, and compares a screenshot of the page with the example's `reference.png`. `scene-shot.mts` takes
 * the shot, on Playwright's fake clock, `RUN_MS` after the example is up. A shot fails when more than `TOLERANCE` of
 * its pixels differ from the reference, or when the page logs an error or a warning, throws, reloads or fails a
 * request. A failure writes the expected, actual and diff images side by side to
 * `.pr_uploads/examples/<id>-<renderer>.png`. Every run keeps its shots in `.temp/example-shots/` and its results in
 * `.temp/example-shots.json`.
 *
 * Both renderers compare against the one reference, taken on WebGPU: the examples render the same on each, and the
 * tolerance absorbs the few pixels they don't. An example in `WEBGL_DIFFERS` draws something else on WebGL on
 * purpose, so its WebGL shot isn't compared and fails only on the page problems listed above. `--update` writes the
 * WebGPU shot as the reference of each example whose reference is missing or fails, and leaves passing references
 * alone so a full update doesn't churn every PNG.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import pixelmatch from 'pixelmatch';
import type { Browser } from 'playwright';
import { PNG } from 'pngjs';

import { resizeImage, saveFailureArtifact } from './compare-command.mts';
import type { Renderer } from './scene-shot.mts';
import {
  RENDERERS,
  ROOT,
  VIEWPORT,
  exampleIds,
  launchBrowser,
  sceneFrameUrl,
  shootScene,
  startPlayground,
} from './scene-shot.mts';

const EXAMPLES = path.join(ROOT, 'examples');
const SHOTS = path.join(ROOT, '.temp/example-shots');
const DIFFS = path.join(ROOT, '.pr_uploads/examples');
/** The fraction of pixels a shot may differ from its reference by: run-to-run drift and WebGL against WebGPU */
const TOLERANCE = 0.005;
/** Wider tolerances for the examples that drift more */
const EXAMPLE_TOLERANCE: Record<string, number> = {
  // The wireframe's one-pixel lines cover the whole terrain, and WebGL rasterises them a little differently.
  geometry_custom: 0.02,
  // So do 100,000 shapes a pixel or two across.
  'instancing_batched-mesh': 0.015,
  // The video decodes in real time, so the frame it shows drifts by a few.
  materials_video: 0.02,
};
/** Examples that draw something else on WebGL on purpose */
const WEBGL_DIFFERS: ReadonlySet<string> = new Set([
  // WebGL has no fragment fetch, so the balls stay the flat discs the fetch turns into spheres.
  'shaders_impostor-pipe',
]);
/** How far pixelmatch lets one pixel's colour drift before it counts as different */
const PIXEL_THRESHOLD = 0.1;

interface ShotResult {
  id: string;
  renderer: Renderer;
  passed: boolean;
  /** Pixels that differ from the reference, or -1 when there was nothing to compare */
  diff: number;
  tolerance: number;
  problems: string[];
  /** Whether this shot was written as the reference */
  updated: boolean;
}

const args = process.argv.slice(2);
const update = args.includes('--update');
const rendererArg = valueOf('--renderer');
const workers = Number(valueOf('--workers') ?? Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2))));
const wanted = args.filter((arg, i) => !arg.startsWith('--') && !['--renderer', '--workers'].includes(args[i - 1]));
const renderers = RENDERERS.filter((renderer) => !rendererArg || renderer === rendererArg);

/**
 * The value after `flag` on the command line
 * @param flag - The flag, with its dashes.
 */
function valueOf(flag: string): string | undefined {
  const i = args.indexOf(flag);

  return i === -1 ? undefined : args[i + 1];
}

const all = exampleIds();
const unknown = wanted.filter((id) => !all.includes(id));

if (unknown.length) {
  console.error(`No example folder with an index.ts: ${unknown.join(', ')}`);
  process.exit(1);
}

const ids = wanted.length ? wanted : all;
const server = await startPlayground(ids.map((id) => path.join(EXAMPLES, id, 'index.ts')));

fs.mkdirSync(SHOTS, { recursive: true });
// Only this run's failures leave diffs.
fs.rmSync(DIFFS, { recursive: true, force: true });
const results: ShotResult[] = [];
const queue = [...ids];

console.log(`Shooting ${ids.length} examples on ${renderers.join(' and ')} with ${workers} browsers`);

/** Takes examples off the queue until it's empty, each in a fresh context of its own browser */
async function work(): Promise<void> {
  const browser = await launchBrowser();

  try {
    for (let id = queue.shift(); id; id = queue.shift()) {
      for (const renderer of renderers) {
        const result = await check(browser, id, renderer);

        results.push(result);
        report(result);
      }
    }
  } finally {
    await browser.close();
  }
}

/**
 * Shoots `id` on `renderer` and checks the shot against its reference, writing the reference when updating
 * @param browser - The worker's browser.
 * @param id - The example's folder name.
 * @param renderer - The renderer to ask the example for.
 */
async function check(browser: Browser, id: string, renderer: Renderer): Promise<ShotResult> {
  const tolerance = EXAMPLE_TOLERANCE[id] ?? TOLERANCE;
  const result: ShotResult = { id, renderer, passed: false, diff: -1, tolerance, problems: [], updated: false };
  const referencePath = path.join(EXAMPLES, id, 'reference.png');
  let png: Buffer;

  try {
    png = await shootScene(browser, sceneFrameUrl(server, 'example', id, renderer), result.problems);
    fs.writeFileSync(path.join(SHOTS, `${id}-${renderer}.png`), png);
  } catch (error) {
    result.problems.push(error instanceof Error ? error.message : String(error));

    return result;
  }

  if (renderer === 'webgl' && WEBGL_DIFFERS.has(id)) {
    result.passed = !result.problems.length;

    return result;
  }

  const actual = PNG.sync.read(png);
  const limit = Math.floor(tolerance * actual.width * actual.height);
  const expected = fs.existsSync(referencePath) ? PNG.sync.read(fs.readFileSync(referencePath)) : null;
  let diffImage: PNG | null = null;

  if (expected) {
    const width = Math.max(actual.width, expected.width);
    const height = Math.max(actual.height, expected.height);

    diffImage = new PNG({ width, height });
    result.diff = pixelmatch(
      resizeImage(actual, width, height).data,
      resizeImage(expected, width, height).data,
      diffImage.data,
      width,
      height,
      { threshold: PIXEL_THRESHOLD },
    );
  }

  const matches = result.diff >= 0 && result.diff <= limit;

  // Only a clean WebGPU shot becomes a reference, so a broken page can't be written over a good one.
  if (update && renderer === 'webgpu' && !matches && !result.problems.length) {
    fs.writeFileSync(referencePath, png);
    result.updated = true;
  }
  result.passed = (matches || result.updated) && !result.problems.length;
  if (!expected && !result.updated) result.problems.push('no reference.png: run with --update to take one');
  if (!result.passed && expected && diffImage) {
    saveFailureArtifact(`${id}-${renderer}.png`, expected, actual, diffImage, 'examples');
  }

  return result;
}

/**
 * Prints one line for a shot, and its problems under it
 * @param result - The shot's result.
 */
function report(result: ShotResult): void {
  const { id, renderer, passed, diff, tolerance, problems, updated } = result;
  const pixels = VIEWPORT.width * VIEWPORT.height;
  const share = diff < 0 ? 'no comparison' : `${diff} px (${((100 * diff) / pixels).toFixed(2)}%)`;
  const note = updated ? ', reference written' : passed ? '' : `, over ${(tolerance * 100).toFixed(2)}%`;

  console.log(`${passed ? 'pass' : 'FAIL'} ${id} ${renderer}: ${share}${note}`);
  for (const problem of problems) console.log(`     ${problem}`);
}

try {
  await Promise.all(Array.from({ length: Math.min(workers, ids.length) }, work));
} finally {
  await server.close();
}

const failed = results.filter((result) => !result.passed);

fs.mkdirSync(path.join(ROOT, '.temp'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '.temp/example-shots.json'), JSON.stringify(results, null, 2));
console.log(
  failed.length
    ? `\n${failed.length} of ${results.length} shots failed; diffs in .pr_uploads/examples/`
    : `\nAll ${results.length} shots passed`,
);
process.exit(failed.length ? 1 : 0);
