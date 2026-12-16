/**
 * Screenshots playground scenes and examples: `npm run shot -- <playground|example>/<id>[?<query>]…
 * [--renderer webgpu|webgl] [--out <dir>] [--wait <ms>]`.
 *
 * Serves the playground on a free port, opens each scene in the scene frame on WebGPU and on WebGL at 1280 × 720, and
 * writes `<out>/<id>-<renderer>.png`, by default to `.temp/shots/`. A query after the ID, as in
 * `playground/pr-92?bias=old`, goes to the scene's page and into the file's name. `scene-shot.mts` takes the shot on
 * the fake clock, `--wait` ms after the scene is up (480 by default), the way `example-shots.mts` does.
 *
 * Prints each PNG's path, then under it the page's console errors and warnings, page errors and failed requests, and a
 * note when the shot is a single colour. A scene that never comes up prints FAIL with its problems. The run exits with
 * 1 when a shot fails or has a problem other than a console warning.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { PNG } from 'pngjs';

import type { Renderer, SceneType } from './scene-shot.mts';
import {
  RENDERERS,
  ROOT,
  RUN_MS,
  exampleIds,
  launchBrowser,
  playgroundScenes,
  sceneFrameUrl,
  shootScene,
  startPlayground,
} from './scene-shot.mts';

interface Target {
  /** The argument as given, such as `playground/pr-92?bias=old` */
  name: string;
  type: SceneType;
  id: string;
  query: string;
  file: string;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { renderer: { type: 'string' }, out: { type: 'string' }, wait: { type: 'string' } },
});
const renderers = RENDERERS.filter((renderer) => !values.renderer || renderer === values.renderer);
const out = path.resolve(values.out ?? path.join(ROOT, '.temp/shots'));
const runMs = Number(values.wait ?? RUN_MS);
const scenes = playgroundScenes();
const examples = new Set(exampleIds());
const errors: string[] = [];
const targets: Target[] = [];

if (!positionals.length) errors.push('Name a scene to shoot, as in `npm run shot -- playground/default`.');
if (!renderers.length) errors.push(`--renderer is webgpu or webgl, not ${values.renderer}.`);
if (!(runMs >= 0)) errors.push(`--wait is a time in ms, not ${values.wait}.`);
for (const name of positionals) {
  const [scene, query = ''] = name.split(/\?(.*)/);
  const [type, id] = scene.split('/');

  if (type === 'playground' && scenes.has(id)) {
    targets.push({ name, type, id, query, file: scenes.get(id)! });
  } else if (type === 'example' && examples.has(id)) {
    targets.push({ name, type, id, query, file: path.join(ROOT, 'examples', id, 'index.ts') });
  } else if (type === 'playground') {
    errors.push(
      `No playground scene ${id}: no ${id}.playground.ts under playground/. There are ${[...scenes.keys()].join(', ')}.`,
    );
  } else if (type === 'example') {
    errors.push(`No example ${id}: no examples/${id}/index.ts.`);
  } else {
    errors.push(`${name} isn't playground/<id> or example/<id>.`);
  }
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}

const server = await startPlayground(targets.map((target) => target.file));
const browser = await launchBrowser();
let failed = false;

fs.mkdirSync(out, { recursive: true });
try {
  for (const target of targets) {
    for (const renderer of renderers) await take(target, renderer);
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);

/**
 * Shoots one scene on one renderer, and prints the PNG's path and the page's problems
 * @param target - The scene.
 * @param renderer - The renderer to ask the scene for.
 */
async function take(target: Target, renderer: Renderer): Promise<void> {
  const slug = target.query ? `-${target.query.replace(/[^\w-]+/g, '-')}` : '';
  const file = path.join(out, `${target.id}${slug}-${renderer}.png`);
  const url = sceneFrameUrl(server, target.type, target.id, renderer, target.query);
  const problems: string[] = [];

  try {
    const png = await shootScene(browser, url, problems, runMs);

    fs.writeFileSync(file, png);
    if (isOneColour(png)) problems.push('the shot is a single colour');
    console.log(file);
  } catch (error) {
    console.log(`FAIL ${target.name} on ${renderer}: ${error instanceof Error ? error.message : String(error)}`);
    failed = true;
  }
  for (const problem of problems) console.log(`  ${problem}`);
  if (problems.some((problem) => !problem.startsWith('console warning'))) failed = true;
}

/**
 * Whether every pixel of a PNG is the same colour, as when a scene draws nothing
 * @param png - The encoded PNG.
 */
function isOneColour(png: Buffer): boolean {
  const { data } = PNG.sync.read(png);
  const first = data.readUInt32LE(0);

  for (let i = 4; i < data.length; i += 4) if (data.readUInt32LE(i) !== first) return false;

  return true;
}
