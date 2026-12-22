// Measures two builds of the package and prints the size change as Markdown, which the
// Bundle Size workflow posts on each PR. Each argument is a checkout that ran `npm run build`:
//
//   node scripts/build/bundle/size.mts <base checkout> <head checkout>
//
// It measures the gzip size of the CDN entry files and of the apps in `apps/`, bundled with
// pixi.js by bundle.mts. It also lists the code each app loads upfront that it should load only
// through `import()`, with the pixi.js imports that pull it in. Both builds bundle the apps from this checkout, which `npm run test:types` keeps in step with
// the API, so an app that uses an API the base lacks fails on the base only.
//
// In GitHub Actions it sets the step output `changed` to whether a CDN file or an app changed size.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  APPS,
  bundle,
  BUNDLERS,
  describeModules,
  describePulls,
  formatBytes,
  importsPulling,
  KNOWN_PIXI_IMPORTS,
  LAZY_CODE,
  misplacedCode,
  moduleSizes,
  PIXI_APP,
  upfrontLazyCode,
  withPixiImports,
} from './bundle.mts';
import type { Bundler, Chunk, Pull } from './bundle.mts';

interface AppSize {
  /** Gzip bytes of the entry and every chunk it imports statically, pixi.js included */
  upfront: number;
  /** `upfront` less the plain pixi.js app's */
  added: number;
  /** Gzip bytes of the chunks only `import()` reaches */
  lazy: number;
  /** Minified bytes of each `LAZY_CODE` entry loaded upfront beyond the plain pixi.js app, then of the GLSL and WGSL strings */
  backends: number[];
}

interface Misplaced {
  apps: string[];
  /** Keyed by the `pixi.js` export */
  pulls: Map<string, Pull>;
}

interface Measurements {
  /** Gzip bytes of each CDN entry file */
  cdn: Map<string, number>;
  /** Keyed by bundler, then app; an app that failed to bundle holds the error */
  apps: Map<string, Map<string, AppSize | string>>;
  /** The apps that load code upfront where it shouldn't, keyed by what they load */
  misplaced: Map<string, Misplaced>;
}

const PIXI_ID = 'pixi';
const CDN_ENTRY = { Core: 'pixijs-3d.min.mjs', Extras: 'pixijs-3d-extras.min.mjs' };
const BACKEND_COLUMNS = [...LAZY_CODE.map((code) => code.label), 'GLSL', 'WGSL'];

const sum = (values: Iterable<number>): number => [...values].reduce((total, value) => total + value, 0);

/** The summed gzip size of the chunks, each compressed on its own as a server sends it */
const measureChunks = (chunks: Chunk[]): number => sum(chunks.map((chunk) => gzipSync(chunk.code).length));

function measureCdn(root: string): Map<string, number> {
  const dist = path.join(root, 'dist');
  const names = Object.values(CDN_ENTRY).filter((name) => fs.existsSync(path.join(dist, name)));

  if (names.length === 0) throw new Error(`bundle-size: no CDN files in ${dist}; run \`npm run build\` first`);

  return new Map(names.map((name) => [name, gzipSync(fs.readFileSync(path.join(dist, name))).length]));
}

/**
 * The length of each template literal tagged with a comment such as `/* glsl *\/`, walking
 * `${}` and the templates nested in them
 * @param source - TypeScript source
 * @param tag - The language the comment names
 */
function taggedLength(source: string, tag: string): number {
  let total = 0;

  for (const match of source.matchAll(new RegExp(String.raw`/\*\s*${tag}\s*\*/\s*\``, 'g'))) {
    const start = match.index + match[0].length;
    const open = ['`'];
    let i = start;

    for (; i < source.length && open.length > 0; i++) {
      const char = source[i];

      if (char === '\\') {
        i++;
      } else if (open[open.length - 1] === '`') {
        if (char === '`') open.pop();
        else if (char === '$' && source[i + 1] === '{') {
          open.push('{');
          i++;
        }
      } else if (char === '`' || char === '{') {
        open.push(char);
      } else if (char === '}') {
        open.pop();
      }
    }
    total += i - start - 1;
  }

  return total;
}

/** GLSL and WGSL string bytes of each source file, keyed by path */
const shaderSources = new Map<string, [glsl: number, wgsl: number]>();

/**
 * The GLSL and WGSL string bytes of the modules. They're read from `src/`, since neither build
 * keeps the language tags; minifying leaves a template literal as written.
 * @param modules - Bytes of each module, keyed by name
 * @param root - The checkout they were bundled from
 */
function measureShaders(modules: Map<string, number>, root: string): [glsl: number, wgsl: number] {
  const total: [number, number] = [0, 0];

  for (const name of modules.keys()) {
    const file = path.join(root, 'src', name.replace(/\.mjs$/, '.ts'));

    if (!shaderSources.has(file)) {
      const source = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';

      shaderSources.set(file, [taggedLength(source, 'glsl'), taggedLength(source, 'wgsl')]);
    }

    const [glsl, wgsl] = shaderSources.get(file) ?? [0, 0];

    total[0] += glsl;
    total[1] += wgsl;
  }

  return total;
}

const errorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    // Up to rolldown's code frame
    .split('╭')[0]
    .replace(/[^\s"]*\/dist\//g, 'dist/')
    .replace(/\s+/g, ' ')
    .slice(0, 300);

async function measure(root: string): Promise<Measurements> {
  const apps = new Map<string, Map<string, AppSize | string>>();
  const misplaced = new Map<string, Misplaced>();

  for (const bundler of Object.keys(BUNDLERS) as Bundler[]) {
    const pixi = await bundle(PIXI_APP, bundler, root);
    const baseline = await bundle(withPixiImports(PIXI_APP, KNOWN_PIXI_IMPORTS), bundler, root);
    const pixiUpfront = measureChunks(pixi.upfront);
    const sizes = new Map<string, AppSize | string>([
      [PIXI_ID, { upfront: pixiUpfront, added: 0, lazy: measureChunks(pixi.lazy), backends: [] }],
    ]);

    for (const app of APPS) {
      try {
        const result = await bundle(app.source, bundler, root);
        const upfront = moduleSizes(result.upfront);
        const upfrontSize = measureChunks(result.upfront);

        sizes.set(app.id, {
          upfront: upfrontSize,
          added: upfrontSize - pixiUpfront,
          lazy: measureChunks(result.lazy),
          backends: [
            ...[...upfrontLazyCode(upfront, pixi).values()].map((each) => sum(each.values())),
            ...measureShaders(upfront, root),
          ],
        });
        for (const [code, found] of misplacedCode(app, upfrontLazyCode(upfront, baseline))) {
          const key = `${code.label} loads upfront with ${bundler}, ${describeModules(found)}`;
          const entry = misplaced.get(key) ?? { apps: [], pulls: new Map<string, Pull>() };

          entry.apps.push(app.title);
          for (const pull of await importsPulling(bundler, root, upfront, found)) {
            const importers = [...(entry.pulls.get(pull.name)?.importers ?? []), ...pull.importers];

            entry.pulls.set(pull.name, { ...pull, importers: [...new Set(importers)] });
          }
          misplaced.set(key, entry);
        }
      } catch (error) {
        sizes.set(app.id, errorMessage(error));
      }
    }
    apps.set(bundler, sizes);
  }

  return { cdn: measureCdn(root), apps, misplaced };
}

type Row = [label: string, before: number[] | undefined, after: number[] | undefined];

function cell(before: number | undefined, after: number | undefined): string {
  if (after === undefined) return before === undefined ? '' : 'removed';
  if (before === undefined) return `${formatBytes(after)} (new)`;

  const delta = after - before;

  if (delta === 0) return formatBytes(after);

  const sign = delta > 0 ? '+' : '-';
  const percent = before === 0 ? '' : ` (${sign}${((Math.abs(delta) / before) * 100).toFixed(2)}%)`;

  return `${formatBytes(after)} **${sign}${formatBytes(Math.abs(delta))}**${percent}`;
}

function table(columns: string[], rows: Row[]): string[] {
  return [
    `| ${columns.join(' | ')} |`,
    `| :-- |${' --: |'.repeat(columns.length - 1)}`,
    ...rows.map(
      ([label, before, after]) =>
        `| ${label} | ${columns
          .slice(1)
          .map((_, i) => cell(before?.[i], after?.[i]))
          .join(' | ')} |`,
    ),
  ];
}

const details = (summary: string, body: string[]): string[] => [
  '',
  '<details>',
  `<summary>${summary}</summary>`,
  '',
  ...body,
  '',
  '</details>',
];

const entry = (sizes: Map<string, number>, name: string): number[] | undefined =>
  sizes.has(name) ? [sizes.get(name) ?? 0] : undefined;

function report(base: Measurements, head: Measurements): string {
  const appRow = (bundler: string, id: string, label: string, parts: (keyof AppSize)[]): Row => {
    const [before, after] = [base, head].map((measurements) => measurements.apps.get(bundler)?.get(id));
    const values = (size: AppSize | string | undefined): number[] | undefined =>
      typeof size === 'object' ? parts.flatMap((part) => size[part]) : undefined;
    const failed = typeof before === 'string' || typeof after === 'string';

    return [failed ? `${label} (failed, see below)` : label, values(before), values(after)];
  };
  const lines = [
    '### Bundle size',
    '',
    'Gzip sizes of this PR merged into its base branch, compared with the base. An app row is what the app ' +
      'loads upfront on top of a plain pixi.js app, bundled with rolldown from the npm build.',
  ];

  if (head.misplaced.size > 0) {
    lines.push('', "**Code loads upfront where it shouldn't** (minified sizes):", '');
    for (const [what, { apps, pulls }] of head.misplaced) {
      lines.push(`- ${what}`);
      if (pulls.size > 0) lines.push(`  - ${describePulls([...pulls.values()])}`);
      lines.push(`  - Apps: ${apps.join('; ')}`);
    }
  }

  for (const [group, cdnFile] of Object.entries(CDN_ENTRY)) {
    lines.push(
      '',
      ...table(
        [group, 'Gzip'],
        [
          [`CDN \`${cdnFile}\``, entry(base.cdn, cdnFile), entry(head.cdn, cdnFile)],
          ...APPS.filter((app) => app.group === group).map(({ id, title }) => appRow('rolldown', id, title, ['added'])),
        ],
      ),
    );
  }

  for (const bundler of Object.keys(BUNDLERS)) {
    const backendRows = APPS.map(({ id, title }) => appRow(bundler, id, title, ['backends']));
    // Columns that are zero for every app on both sides are left out.
    const shown = BACKEND_COLUMNS.map((_, i) => i).filter((i) =>
      backendRows.some(([, before, after]) => (before?.[i] ?? 0) > 0 || (after?.[i] ?? 0) > 0),
    );

    lines.push(
      ...details(`Apps bundled with ${bundler}`, [
        'Gzip sizes, pixi.js included. Lazy is the chunks only `import()` reaches: the renderers, of which a page ' +
          'loads one, and the meshopt decoder.',
        '',
        ...table(
          ['App', 'Upfront', 'Lazy'],
          [
            appRow(bundler, PIXI_ID, 'Plain pixi.js app', ['upfront', 'lazy']),
            ...APPS.map(({ id, title }) => appRow(bundler, id, title, ['upfront', 'lazy'])),
          ],
        ),
        '',
        'The minified code each app loads upfront that a plain pixi.js app loads only through `import()`, or not ' +
          'at all. An app loads a backend upfront only if it imports that backend. GLSL and WGSL are the ' +
          '`/* glsl */` and `/* wgsl */` strings of the `@pixi/3d` modules it loads upfront; shader bits hold both ' +
          'languages, so every app loads both.',
        '',
        ...table(
          ['App', ...shown.map((i) => BACKEND_COLUMNS[i])],
          backendRows.map(([label, before, after]) => [
            label,
            before && shown.map((i) => before[i]),
            after && shown.map((i) => after[i]),
          ]),
        ),
      ]),
    );
  }

  const failures: string[] = [];

  for (const [side, measurements] of [
    ['base', base],
    ['PR', head],
  ] as const) {
    for (const [bundler, sizes] of measurements.apps) {
      for (const [id, size] of sizes) {
        if (typeof size === 'string') {
          failures.push(`- The \`${id}\` app failed with ${bundler} on the ${side}: ${size}`);
        }
      }
    }
  }
  if (failures.length > 0) lines.push('', ...failures);

  return lines.join('\n');
}

const [baseRoot, headRoot] = process.argv.slice(2);

if (!baseRoot || !headRoot) {
  throw new Error('Usage: node scripts/build/bundle/size.mts <base checkout> <head checkout>');
}

const base = await measure(path.resolve(baseRoot));
const head = await measure(path.resolve(headRoot));
const shipped = ({ cdn, apps }: Measurements): string =>
  JSON.stringify([[...cdn], [...apps].map(([bundler, sizes]) => [bundler, [...sizes]])]);

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${shipped(base) !== shipped(head)}\n`);
}
console.log(report(base, head));
