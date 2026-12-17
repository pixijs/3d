/**
 * Screenshots a playground scene or an example in the playground's scene frame, for `example-shots.mts` and
 * `shot.mts`.
 *
 * The page runs on Playwright's fake clock, so the motion lands on the same frame in every run, and with reduced
 * motion, so an example's loading screen leaves at once. The shot comes a set time of fake clock after the scene is up.
 * An example is up when its canvas is in and its loading screen gone; a playground scene is up when its default export
 * resolves.
 */
import fs from 'node:fs';
import path from 'node:path';

import { globSync } from 'glob';
import type { Browser, Page } from 'playwright';
import { chromium } from 'playwright';
import type { ViteDevServer } from 'vite';
import { createServer } from 'vite';

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const RENDERERS = ['webgpu', 'webgl'] as const;
/** The size the examples are laid out for; the pane sits in its top-right corner */
export const VIEWPORT = { width: 1280, height: 720 };
/**
 * Fake time the scene runs after it's up and before the shot: 30 frames, so the pane's read-only rows have refreshed
 * once (Tweakpane polls them every 200 ms) and anything a frame late has landed, while the picture is still the one
 * the scene opens on
 */
export const RUN_MS = 480;
const FRAME_MS = 16;
/**
 * The fake clock starts here and runs in real time while the page opens, then pauses a minute on, a time no slow open
 * passes
 */
const CLOCK_START = 1_700_000_000_000;
const CLOCK_PAUSE = CLOCK_START + 60_000;
/** Real time a scene has to load its assets and come up */
const LOAD_TIMEOUT_MS = 60_000;

export type Renderer = (typeof RENDERERS)[number];
export type SceneType = 'playground' | 'example';

/** What the page keeps for the runner: when the scene came up, and the clock unrounded */
interface SceneShot {
  start: number | null;
  now: () => number;
}

declare global {
  interface Window {
    sceneShot?: SceneShot;
  }
}

/** The folder names of the examples, each an `examples/<id>/index.ts` */
export function exampleIds(): string[] {
  const examples = path.join(ROOT, 'examples');

  return fs
    .readdirSync(examples)
    .filter((id) => fs.existsSync(path.join(examples, id, 'index.ts')))
    .sort();
}

/** The playground's scenes, each `*.playground.ts` file by its basename, as `sceneDiscovery.ts` names them */
export function playgroundScenes(): Map<string, string> {
  const files = globSync('playground/**/*.playground.ts', { cwd: ROOT, absolute: true, ignore: '**/node_modules/**' });

  return new Map(files.sort().map((file) => [path.basename(file, '.playground.ts'), file]));
}

/**
 * Serves the playground the way `npm start` does, on a free port. Watching and hot reload are off, so nothing reloads
 * a page mid-shot, and `files` are scanned up front, so a dependency met late can't re-bundle and reload a page. Vite
 * doesn't echo the page's console, which {@link shootScene} collects.
 * @param files - The source files of the scenes to shoot.
 */
export async function startPlayground(files: string[]): Promise<ViteDevServer> {
  const server = await createServer({
    configFile: path.join(ROOT, 'playground/vite.config.ts'),
    root: path.join(ROOT, 'playground'),
    logLevel: 'warn',
    clearScreen: false,
    server: { port: 0, hmr: false, watch: null, forwardConsole: false },
    optimizeDeps: { entries: ['scene-frame.html', ...files] },
  });

  return server.listen();
}

/** Chromium with the flags it needs to draw WebGPU headless */
export function launchBrowser(): Promise<Browser> {
  return chromium.launch({ args: ['--enable-gpu', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
}

/**
 * The scene frame's URL for a scene
 * @param server - The playground's server.
 * @param type - Whether the scene is a playground scene or an example.
 * @param id - The scene's ID: a playground file's basename, or an example's folder name.
 * @param renderer - The renderer to ask the scene for.
 * @param query - More query parameters for the scene, such as `theme=dark`.
 */
export function sceneFrameUrl(
  server: ViteDevServer,
  type: SceneType,
  id: string,
  renderer: Renderer,
  query = '',
): string {
  const extra = query ? `&${query}` : '';

  return `${server.resolvedUrls!.local[0]}scene-frame.html?type=${type}&id=${id}&renderer=${renderer}${extra}`;
}

/**
 * Opens a scene, runs it `runMs` of fake time after it's up, and returns the page's screenshot as a PNG. Throws when
 * the scene never comes up.
 * @param browser - The browser to open the scene in, in a fresh context.
 * @param url - The scene's {@link sceneFrameUrl}.
 * @param problems - Where the page's errors, warnings and failed requests go.
 * @param runMs - Fake time the scene runs after it's up.
 */
export async function shootScene(browser: Browser, url: string, problems: string[], runMs = RUN_MS): Promise<Buffer> {
  const type = new URL(url).searchParams.get('type');
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, reducedMotion: 'reduce' });

  try {
    // The scene frame posts a throwing scene as a message instead of logging it, so log it.
    await context.addInitScript(() => {
      window.addEventListener('message', (event) => {
        if (event.data?.type === 'scene-error') console.error(`scene-error: ${event.data.message}`);
      });
    });
    await context.clock.install({ time: CLOCK_START });
    // The fake clock fires animation frames every 16 ms of its own time, but a scene starts its ticker when its
    // downloads finish, in real time, anywhere between two frames, and pixi's ticker times its first frame from that
    // start. Rounding performance.now() down to the frame makes every frame 16 ms long, so the motion is the same in
    // every run. The page also notes the moment the scene came up. The scene frame's module awaits a playground
    // scene's default export, and importing that module again resolves once that module has finished.
    await context.addInitScript((sceneType) => {
      const now = performance.now.bind(performance);
      const shot: SceneShot = { start: null, now };
      const cameUp = (): void => {
        shot.start = performance.now();
      };

      performance.now = () => Math.floor(now() / 16) * 16;
      window.sceneShot = shot;
      if (sceneType === 'playground') {
        window.addEventListener('DOMContentLoaded', () => {
          const entry = document.querySelector<HTMLScriptElement>('script[src*="scene-frame-entry"]')!.src;

          void import(entry).then(cameUp);
        });

        return;
      }

      const observer = new MutationObserver(() => {
        if (!document.querySelector('canvas') || document.querySelector('.theme-load')) return;
        cameUp();
        observer.disconnect();
      });

      observer.observe(document, { childList: true, subtree: true });
    }, type);

    const page = await context.newPage();
    let loads = 0;

    await page.clock.pauseAt(CLOCK_PAUSE);
    page.on('load', () => loads++);
    page.on('console', (message) => {
      const kind = message.type();

      if (kind === 'error' || kind === 'warning') problems.push(`console ${kind}: ${message.text().slice(0, 500)}`);
    });
    page.on('pageerror', (error) => problems.push(`page error: ${error.message.slice(0, 500)}`));
    page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()}`));
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    await page.goto(url, { waitUntil: 'load', timeout: LOAD_TIMEOUT_MS });

    // Assets load in real time, so step the paused clock until the scene is up. A load that fails leaves an example's
    // loading screen up with a note, so an error while loading ends the wait.
    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    let clock = await readClock(page);

    while (clock.start === null) {
      if (problems.some((problem) => !problem.startsWith('console warning'))) throw new Error('never came up');
      if (Date.now() > deadline) throw new Error(`still loading after ${LOAD_TIMEOUT_MS / 1000} s`);
      await page.clock.runFor(FRAME_MS);
      await page.waitForTimeout(50);
      clock = await readClock(page);
    }
    // Then run it to `runMs` after it came up, a frame at a time, with a moment of real time each frame so the GPU
    // keeps up and any readback the scene waits on arrives.
    for (let left = clock.start + runMs - clock.now; left > 0; left -= FRAME_MS) {
      await page.clock.runFor(Math.min(FRAME_MS, left));
      await page.waitForTimeout(4);
    }
    // The last frame reaches the screen in real time.
    await page.waitForTimeout(300);
    if (loads > 1) problems.push('the page reloaded during the shot');

    return await page.screenshot();
  } finally {
    await context.close();
  }
}

/**
 * When the scene came up, if it has, and the fake clock's time now, unrounded
 * @param page - The scene's page.
 */
async function readClock(page: Page): Promise<{ start: number | null; now: number }> {
  return page.evaluate(() => ({ start: window.sceneShot!.start, now: window.sceneShot!.now() }));
}
