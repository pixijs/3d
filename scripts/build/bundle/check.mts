// Bundles each app in `apps/` against this checkout's npm build, pixi.js included, with rolldown
// and esbuild, and fails when code loads where it shouldn't. Run after `npm run build`.
//
// - Code in `LAZY_CODE` (bundle.mts) loads upfront only in an app that imports its backend, or
//   when a pixi.js app importing `KNOWN_PIXI_IMPORTS` loads it upfront too. For pixi.js code it
//   names the imports that pull it in.
// - An app that imports a backend loads that backend's code upfront, and every app bundles both.
// - Loading one backend loads no code of the other beyond what that pixi.js app bundles.
// - The `sideEffects` list in package.json drops no `init.mjs` the app reaches.
import fs from 'node:fs';
import path from 'node:path';

import {
  APPS,
  BACKEND_CODE,
  bundle,
  BUNDLERS,
  describeModules,
  describePulls,
  formatBytes,
  importsPulling,
  KNOWN_PIXI_IMPORTS,
  LAZY_CODE,
  loadedWith,
  misplacedCode,
  moduleSizes,
  PIXI_APP,
  pixiImports,
  probeUpfront,
  upfrontLazyCode,
  withPixiImports,
} from './bundle.mts';
import type { App, Backend, Bundle, Bundler, Chunk } from './bundle.mts';

const root = process.cwd();
const inits = fs
  .globSync('**/init.mjs', { cwd: path.join(root, 'dist') })
  .map((file) => file.split(path.sep).join('/'));

/**
 * One message per broken rule
 * @param app - The app
 * @param bundler - The bundler
 * @param result - The app's bundle
 * @param baseline - The pixi.js app that imports `KNOWN_PIXI_IMPORTS`, from the same bundler
 */
async function checkApp(app: App, bundler: Bundler, result: Bundle, baseline: Bundle): Promise<string[]> {
  if (result.upfront.length === 0) return ['no entry chunk emitted'];

  const messages: string[] = [];
  const upfront = moduleSizes(result.upfront);

  for (const [code, modules] of misplacedCode(app, upfrontLazyCode(upfront, baseline))) {
    const pulls = await importsPulling(bundler, root, upfront, modules);

    messages.push(
      `${code.label} loads upfront, ${describeModules(modules)}` +
        (pulls.length > 0 ? `\n      ${describePulls(pulls)}` : ''),
    );
  }

  const bundled = moduleSizes(result.chunks);

  for (const [backend, code] of Object.entries(BACKEND_CODE)) {
    if (![...bundled.keys()].some(code.test)) messages.push(`no chunk holds ${code.label}`);
    else if (backend === app.backend && ![...upfront.keys()].some(code.test)) {
      messages.push(`${code.label} doesn't load upfront`);
    }
  }

  // A lazy chunk loads with whatever it imports statically, on top of the upfront code.
  const pixiBundled = moduleSizes(baseline.chunks);
  const upfrontChunks = new Set(result.upfront);

  for (const chunk of result.lazy) {
    const loaded = moduleSizes([...loadedWith(chunk, result.chunks)].filter((each) => !upfrontChunks.has(each)));
    const backendCode = (backend: Backend): Map<string, number> =>
      new Map(
        [...loaded].filter(
          ([name]) => !pixiBundled.has(name) && LAZY_CODE.some((code) => code.backend === backend && code.test(name)),
        ),
      );
    const [gl, gpu] = [backendCode('gl'), backendCode('gpu')];

    if (gl.size > 0 && gpu.size > 0) {
      messages.push(
        `${chunk.fileName} loads WebGL and WebGPU code together: ${describeModules(gl)}; ${describeModules(gpu)}`,
      );
    }
  }

  const kept = moduleSizes((await bundle(app.source, bundler, root, { keepAll: true })).upfront);

  for (const init of inits) {
    if (kept.has(init) && !upfront.has(init)) {
      messages.push(`dist/${init} was dropped: no \`sideEffects\` entry in package.json matches it`);
    }
  }

  return messages;
}

const totalBytes = (chunks: Chunk[]): string =>
  formatBytes(chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.code), 0));
const failures: string[] = [];
const knownImported = new Set<string>();
/** Bytes of lazy code each known import pulls upfront, the most any bundler shows */
const knownPulls = new Map(KNOWN_PIXI_IMPORTS.map((name) => [name, 0]));

for (const bundler of Object.keys(BUNDLERS) as Bundler[]) {
  const pixi = await bundle(PIXI_APP, bundler, root);
  const baseline = await bundle(withPixiImports(PIXI_APP, KNOWN_PIXI_IMPORTS), bundler, root);

  for (const name of KNOWN_PIXI_IMPORTS) {
    const pulled = [...upfrontLazyCode(await probeUpfront(bundler, root, name), pixi).values()];
    const bytes = pulled.reduce((sum, modules) => sum + [...modules.values()].reduce((a, b) => a + b, 0), 0);

    knownPulls.set(name, Math.max(knownPulls.get(name) ?? 0, bytes));
  }

  console.log(`${bundler}, pixi.js alone: upfront ${totalBytes(pixi.upfront)}, lazy ${totalBytes(pixi.lazy)}`);
  for (const app of APPS) {
    const result = await bundle(app.source, bundler, root);
    const messages = await checkApp(app, bundler, result, baseline);

    for (const name of pixiImports(moduleSizes(result.upfront), root).keys()) knownImported.add(name);
    console.log(
      `  ${messages.length > 0 ? 'FAIL' : 'ok  '}  ${app.id.padEnd(15)} upfront ${totalBytes(result.upfront)}, lazy ${totalBytes(result.lazy)}`,
    );
    failures.push(...messages.map((message) => `${bundler} ${app.id}: ${message}`));
  }
}

console.log('');
for (const [name, bytes] of knownPulls) {
  const remove = 'remove it from KNOWN_PIXI_IMPORTS in scripts/build/bundle/bundle.mts';

  if (!knownImported.has(name)) failures.push(`no upfront \`@pixi/3d\` module imports \`${name}\` any more; ${remove}`);
  else if (bytes === 0) failures.push(`\`${name}\` no longer pulls pixi.js's lazy code upfront; ${remove}`);
  else console.log(`Known: \`${name}\` pulls ${formatBytes(bytes)} of pixi.js's lazy code upfront`);
}

if (failures.length > 0) {
  console.error(`\nBundle check failed:\n${failures.map((message) => `  - ${message}`).join('\n')}`);
  process.exit(1);
}

console.log('\nBundle check passed.');
