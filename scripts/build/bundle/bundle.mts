// Bundles the apps in `apps/` against a checkout's npm build, pixi.js included, as a Vite app
// (rolldown) or an esbuild app would, and finds code that loads upfront where it shouldn't.
// `check.mts` fails on what it finds; `size.mts` reports it with the sizes.
//
// The two bundlers split code differently. Rolldown places a module after dropping unused code;
// esbuild (like Turbopack) places it by the static imports alone, so a module that any barrel
// imports loads upfront there even when rolldown keeps it lazy. pixi.js's index imports both of
// its renderers, so with esbuild every pixi.js app loads both upfront.
//
// Every app awaits `app.init()` at the top level. Without a top-level await, rolldown's chunk
// optimization merges pixi.js's renderers into the entry and splits nothing.
import fs from 'node:fs';
import path from 'node:path';

import * as esbuild from 'esbuild';
import { rolldown } from 'rolldown';
import type { OutputChunk } from 'rolldown';

export type Backend = 'gl' | 'gpu';

/** One output file of a bundle, in the shape both bundlers can report */
export interface Chunk {
  fileName: string;
  code: string;
  /** The chunks this one imports statically */
  imports: string[];
  isEntry: boolean;
  /** Minified bytes each module adds to the chunk, keyed by {@link moduleName} */
  modules: Map<string, number>;
}

export interface Bundle {
  chunks: Chunk[];
  /** The entry and every chunk it imports statically: what a page loads before the app runs */
  upfront: Chunk[];
  /** The chunks only `import()` reaches */
  lazy: Chunk[];
}

export interface App {
  id: string;
  title: string;
  group: 'Core' | 'Extras';
  source: string;
  /** The backend the app imports itself, whose code it may load upfront */
  backend?: Backend;
}

/** Code a page loads only through `import()`, unless the app imports its `backend` itself */
export interface LazyCode {
  label: string;
  /** Whether a module, by its {@link moduleName}, belongs to this code */
  test: (name: string) => boolean;
  backend?: Backend;
}

interface BundleOptions {
  /** Keeps every module, so no `sideEffects` entry in package.json can drop one */
  keepAll?: boolean;
}

const APPS_DIR = path.join(import.meta.dirname, 'apps');

/**
 * An app's source, read so the bundlers take it as the entry: the root `sideEffects` list doesn't
 * cover `scripts/`, so an app file imported from another entry would be dropped
 * @param file - The app's file name in `apps/`
 * @param imports - Modules the app also imports for their side effects
 */
function appSource(file: string, ...imports: string[]): string {
  const source = fs.readFileSync(path.join(APPS_DIR, `${file}.ts`), 'utf8');

  return [source, ...imports.map((name) => `import '${name}';`)].join('\n');
}

/**
 * The source plus a use of each `pixi.js` export named
 * @param source - An app's source
 * @param names - Exports of `pixi.js`
 */
export function withPixiImports(source: string, names: string[]): string {
  const locals = names.map((_, i) => `pixiImport${i}`);

  return [
    source,
    `import { ${names.map((name, i) => `${name} as ${locals[i]}`).join(', ')} } from 'pixi.js';`,
    `console.log(${locals.join(', ')});`,
  ].join('\n');
}

/** A pixi.js app without `@pixi/3d`, the baseline the other apps are measured and checked against */
export const PIXI_APP = appSource('pixi');

/**
 * `pixi.js` exports that `@pixi/3d` imports and that pull some of pixi.js's lazy renderer code
 * upfront under rolldown. The check holds the apps to a baseline that imports them too, so only a
 * new import fails it, and it fails once one stops pulling or `@pixi/3d` stops importing it.
 */
export const KNOWN_PIXI_IMPORTS = ['BufferResource', 'isSafari', 'TextureView', 'uniformParsers'];

export const APPS: App[] = [
  { id: 'minimal', title: 'Minimal app', group: 'Core', source: appSource('minimal') },
  {
    id: 'minimal-webgl',
    title: 'Minimal app, `@pixi/3d/webgl` imported',
    group: 'Core',
    source: appSource('minimal', '@pixi/3d/webgl'),
    backend: 'gl',
  },
  {
    id: 'minimal-webgpu',
    title: 'Minimal app, `@pixi/3d/webgpu` imported',
    group: 'Core',
    source: appSource('minimal', '@pixi/3d/webgpu'),
    backend: 'gpu',
  },
  { id: 'core', title: 'Every export', group: 'Core', source: appSource('core') },
  { id: 'readme', title: 'README example, with `OrbitCamera`', group: 'Extras', source: appSource('readme') },
  { id: 'extras', title: 'Every export of core and extras', group: 'Extras', source: appSource('extras') },
];

/**
 * Whether a module, by its {@link moduleName}, sits in a folder of that name, in pixi.js or outside it
 * @param folder - The folder name, at any depth
 * @param pixi - Whether the module belongs to pixi.js
 */
const inFolder =
  (folder: string, pixi: boolean) =>
  (name: string): boolean =>
    name.startsWith('pixi.js/') === pixi && name.split('/').includes(folder);

/** `@pixi/3d`'s code for each backend: every `gl` or `gpu` folder, such as `core/gl` and `pipes/mesh/gpu` */
export const BACKEND_CODE: Record<Backend, LazyCode> = {
  gl: { label: "@pixi/3d's WebGL code", test: inFolder('gl', false), backend: 'gl' },
  gpu: { label: "@pixi/3d's WebGPU code", test: inFolder('gpu', false), backend: 'gpu' },
};

export const LAZY_CODE: LazyCode[] = [
  BACKEND_CODE.gl,
  BACKEND_CODE.gpu,
  { label: 'meshoptimizer', test: (name) => name.startsWith('meshoptimizer/') },
  // pixi.js keeps each renderer's code in `gl` and `gpu` folders too. What a plain pixi.js app
  // loads upfront from them is shared code, which upfrontLazyCode leaves out.
  { label: "pixi.js's WebGL code", test: inFolder('gl', true), backend: 'gl' },
  { label: "pixi.js's WebGPU code", test: inFolder('gpu', true), backend: 'gpu' },
  { label: "pixi.js's canvas renderer", test: (name) => name.startsWith('pixi.js/lib/rendering/renderers/canvas/') },
];

/**
 * Maps each `@pixi/3d` import specifier to the file the checkout's `package.json` exports for it
 * @param root - The checkout
 */
function packageEntries(root: string): Record<string, string> {
  const { exports } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    exports: Record<string, string | { default?: string }>;
  };
  const alias: Record<string, string> = {};

  for (const [key, value] of Object.entries(exports)) {
    if (typeof value === 'object' && value.default) {
      alias[key.replace(/^\./, '@pixi/3d')] = path.join(root, value.default);
    }
  }

  return alias;
}

/**
 * A module id as the same name in any checkout: its path in `dist/`, or in `node_modules/` for a dependency
 * @param id - The module id the bundler reports
 * @param root - The checkout
 */
function moduleName(id: string, root: string): string {
  const relative = path.relative(path.join(root, 'dist'), id);
  const nodeModules = id.lastIndexOf(`node_modules${path.sep}`);
  const name = !relative.startsWith('..')
    ? relative
    : nodeModules === -1
      ? path.basename(id)
      : id.slice(nodeModules + 'node_modules/'.length);

  return name.split(path.sep).join('/');
}

const minifiedSizes = new Map<string, number>();

/** Minified bytes of one module's code, cached since the same module recurs in every app */
function minifiedSize(code: string): number {
  let size = minifiedSizes.get(code);

  if (size === undefined) {
    size = esbuild.transformSync(code, { minify: true, loader: 'js' }).code.length;
    minifiedSizes.set(code, size);
  }

  return size;
}

/** The entry's file name: in the checkout, so its imports resolve from the checkout's `node_modules` */
const ENTRY_FILE = 'bundle-app.ts';

async function bundleRolldown(source: string, root: string, { keepAll }: BundleOptions): Promise<Chunk[]> {
  const entry = path.join(root, ENTRY_FILE);
  const alias = packageEntries(root);
  const build = await rolldown({
    input: entry,
    treeshake: !keepAll,
    plugins: [
      {
        name: 'pixijs-3d-bundle',
        resolveId: (id) => (id === entry ? id : (alias[id] ?? null)),
        load: (id) => (id === entry ? { code: source, moduleType: 'ts' } : null),
      },
    ],
    logLevel: 'silent',
  });

  try {
    // Chunk names without a content hash, so a chunk that imports a changed one keeps its size.
    const { output } = await build.generate({ format: 'esm', minify: true, chunkFileNames: '[name].js' });

    return output
      .filter((item): item is OutputChunk => item.type === 'chunk')
      .map(({ fileName, code, imports, isEntry, modules }) => {
        const sizes = new Map<string, number>();

        // rolldown reports each module's code before minifying, comments and all. `\0` marks its runtime.
        for (const [id, module] of Object.entries(modules)) {
          const size = id === entry || id.startsWith('\0') ? 0 : minifiedSize(module.code ?? '');

          if (size > 0) sizes.set(moduleName(id, root), size);
        }

        return { fileName, code, imports, isEntry, modules: sizes };
      });
  } finally {
    await build.close();
  }
}

async function bundleEsbuild(source: string, root: string, { keepAll }: BundleOptions): Promise<Chunk[]> {
  const alias = packageEntries(root);
  const result = await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: source, loader: 'ts', resolveDir: root },
    // Nothing is written; esbuild needs it to name the chunks.
    outdir: 'bundle-out',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    minify: true,
    write: false,
    metafile: true,
    // Ignores `sideEffects` in package.json
    ignoreAnnotations: keepAll,
    plugins: [
      {
        name: 'pixijs-3d-alias',
        setup(build) {
          build.onResolve({ filter: /^@pixi\/3d(\/|$)/ }, (args) => ({ path: alias[args.path] }));
        },
      },
    ],
    logLevel: 'silent',
  });
  const files = result.outputFiles.filter((file) => file.path.endsWith('.js'));
  // esbuild hashes the chunk names with the package's location on disk, so each hash becomes one
  // placeholder of the same length: otherwise the same code compresses differently in each checkout.
  const hashes = files.flatMap((file) => /-(\w{8})\.js$/.exec(file.path)?.[1] ?? []);

  return files.map((file) => {
    const fileName = path.relative(root, file.path);
    const meta = result.metafile.outputs[fileName];
    const sizes = new Map<string, number>();

    for (const [input, { bytesInOutput }] of Object.entries(meta.inputs)) {
      if (input !== '<stdin>' && bytesInOutput > 0)
        sizes.set(moduleName(path.resolve(root, input), root), bytesInOutput);
    }

    return {
      fileName,
      code: hashes.reduce((code, hash) => code.replaceAll(hash, '00000000'), file.text),
      imports: meta.imports.filter((item) => item.kind === 'import-statement').map((item) => item.path),
      isEntry: meta.entryPoint === '<stdin>',
      modules: sizes,
    };
  });
}

export const BUNDLERS = { rolldown: bundleRolldown, esbuild: bundleEsbuild };

export type Bundler = keyof typeof BUNDLERS;

/**
 * The chunk plus every chunk it imports statically, transitively: what a page loads to run it
 * @param start - The chunk to start from
 * @param chunks - Every chunk in the bundle
 */
export function loadedWith(start: Chunk, chunks: Chunk[]): Set<Chunk> {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const loaded = new Set<Chunk>();
  const pending = [start];

  for (let chunk = pending.pop(); chunk; chunk = pending.pop()) {
    if (loaded.has(chunk)) continue;
    loaded.add(chunk);
    for (const name of chunk.imports) {
      const dep = byName.get(name);

      if (dep) pending.push(dep);
    }
  }

  return loaded;
}

/**
 * Bundles an app's source against a checkout's npm build, pixi.js included
 * @param source - The app's source, which imports `@pixi/3d` and `pixi.js`
 * @param bundler - The bundler to use
 * @param root - The checkout, after `npm run build`
 * @param options - Options for the bundle
 */
export async function bundle(
  source: string,
  bundler: Bundler,
  root: string,
  options: BundleOptions = {},
): Promise<Bundle> {
  const chunks = await BUNDLERS[bundler](source, fs.realpathSync(root), options);
  const entry = chunks.find((chunk) => chunk.isEntry);
  const upfront = entry ? loadedWith(entry, chunks) : new Set<Chunk>();

  return { chunks, upfront: [...upfront], lazy: chunks.filter((chunk) => !upfront.has(chunk)) };
}

/**
 * The bytes each module adds across the chunks, keyed by {@link moduleName}
 * @param chunks - Chunks of one bundle
 */
export function moduleSizes(chunks: Iterable<Chunk>): Map<string, number> {
  const sizes = new Map<string, number>();

  for (const chunk of chunks) {
    for (const [name, size] of chunk.modules) sizes.set(name, (sizes.get(name) ?? 0) + size);
  }

  return sizes;
}

/**
 * The modules of each lazy code that an app loads upfront and a baseline pixi.js app doesn't, with their bytes
 * @param upfront - Bytes of each module the app loads upfront
 * @param pixi - The baseline pixi.js app's bundle, from the same bundler and checkout
 */
export function upfrontLazyCode(upfront: Map<string, number>, pixi: Bundle): Map<LazyCode, Map<string, number>> {
  const shared = moduleSizes(pixi.upfront);
  const found = new Map(LAZY_CODE.map((code) => [code, new Map<string, number>()]));

  for (const [name, size] of upfront) {
    if (shared.has(name)) continue;
    for (const [code, modules] of found) {
      if (code.test(name)) modules.set(name, size);
    }
  }

  return found;
}

export function formatBytes(value: number): string {
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(2)} MB`;
  if (Math.abs(value) >= 1e3) return `${(value / 1e3).toFixed(2)} kB`;

  return `${value} B`;
}

/**
 * Names a few of the modules and sums all of them
 * @param modules - Bytes of each module, keyed by name
 */
export function describeModules(modules: Map<string, number>): string {
  const names = [...modules.keys()].sort((a, b) => (modules.get(b) ?? 0) - (modules.get(a) ?? 0));
  const total = formatBytes([...modules.values()].reduce((sum, size) => sum + size, 0));
  const shown = names.slice(0, 3).join(', ');
  const count = names.length === 1 ? '1 module' : `${names.length} modules`;

  return `${total} in ${count}: ${shown}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
}

/**
 * The lazy code an app loads upfront though it doesn't import that code's backend
 * @param app - The app
 * @param upfront - What {@link upfrontLazyCode} found for it
 */
export function misplacedCode(
  app: App,
  upfront: Map<LazyCode, Map<string, number>>,
): [LazyCode, Map<string, number>][] {
  return [...upfront].filter(([code, modules]) => modules.size > 0 && (!code.backend || code.backend !== app.backend));
}

/** A `pixi.js` export that pulls lazy code upfront */
export interface Pull {
  name: string;
  /** Bytes of the lazy code it pulls */
  bytes: number;
  /** The upfront `@pixi/3d` modules that import it */
  importers: string[];
}

const probes = new Map<string, Promise<Map<string, number>>>();

/**
 * Bytes of each module a plain pixi.js app loads upfront once it also imports one export
 * @param bundler - The bundler
 * @param root - The checkout
 * @param name - The `pixi.js` export
 */
export function probeUpfront(bundler: Bundler, root: string, name: string): Promise<Map<string, number>> {
  const key = `${bundler} ${root} ${name}`;
  let probe = probes.get(key);

  if (!probe) {
    probe = bundle(withPixiImports(PIXI_APP, [name]), bundler, root).then((result) => moduleSizes(result.upfront));
    probes.set(key, probe);
  }

  return probe;
}

/**
 * The `pixi.js` exports that upfront `@pixi/3d` modules import, each with the modules that import it
 * @param upfront - Bytes of each module an app loads upfront
 * @param root - The checkout
 */
export function pixiImports(upfront: Map<string, number>, root: string): Map<string, string[]> {
  const importers = new Map<string, string[]>();

  for (const name of upfront.keys()) {
    const file = path.join(root, 'dist', name);

    if (!fs.existsSync(file)) continue;
    for (const [, list] of fs.readFileSync(file, 'utf8').matchAll(/import\s*\{([^}]*)\}\s*from\s*["']pixi\.js["']/g)) {
      for (const imported of list.split(',').map((specifier) => specifier.trim().split(/\s+as\s+/)[0])) {
        if (imported) importers.set(imported, [...(importers.get(imported) ?? []), name]);
      }
    }
  }

  return importers;
}

/**
 * The `pixi.js` exports that alone pull some of the misplaced pixi.js modules upfront, largest share first
 * @param bundler - The bundler
 * @param root - The checkout
 * @param upfront - Bytes of each module the app loads upfront
 * @param modules - Bytes of each module that shouldn't load upfront
 */
export async function importsPulling(
  bundler: Bundler,
  root: string,
  upfront: Map<string, number>,
  modules: Map<string, number>,
): Promise<Pull[]> {
  const pixiModules = [...modules.keys()].filter((name) => name.startsWith('pixi.js/'));
  const pulls: Pull[] = [];

  if (pixiModules.length === 0) return pulls;
  for (const [name, importers] of pixiImports(upfront, root)) {
    const probe = await probeUpfront(bundler, root, name);
    const bytes = pixiModules.reduce(
      (total, module) => total + (probe.has(module) ? (modules.get(module) ?? 0) : 0),
      0,
    );

    if (bytes > 0) pulls.push({ name, bytes, importers });
  }

  return pulls.sort((a, b) => b.bytes - a.bytes);
}

export function describePulls(pulls: Pull[]): string {
  const described = pulls.map(
    ({ name, bytes, importers }) => `\`${name}\` (${formatBytes(bytes)}, from ${importers.join(', ')})`,
  );

  return `pulled in by ${described.join(', ')}`;
}
