# Playground

The playground is for maintainers: a scene here shows what a change, an issue or a PR does. Examples teach users, so a scene that shows a change belongs here, not in `examples/`. To guard the picture in CI too, write a visual scene (`tests/README.md`).

`npm start` serves the playground on `http://localhost:5173`. It reads `src/` directly, so an edit reloads with no build step. The first start downloads the remote assets.

## Adding a scene

A scene is a `*.playground.ts` file anywhere under `playground/`. `src/scenes/sceneDiscovery.ts` finds it and uses its basename as the scene's ID, so the basename must be unique. A scene for an issue is `issue-<number>.playground.ts`, and one for a PR is `pr-<number>.playground.ts`.

`.gitignore` keeps these scenes local; only `default` and `depth` are committed. `npm run test:lint` skips local scenes, so check one by naming it: `npx oxlint playground/pr-88.playground.ts && npx oxfmt --check playground/pr-88.playground.ts`.

`default.playground.ts` is the template:

- The file default-exports an async function that builds the app.
- `app.init()` takes `rendererPreference` from `src/getPreference.ts`, which reads the page's `renderer` parameter, so switching renderers works.
- Imports come from `@pixi/3d`, `@pixi/3d/webgl`, `@pixi/3d/webgpu` and `@pixi/3d/extras`, which `vite.config.ts` points at `src/`. Like an example, a scene uses only the public API (`CODING_STANDARDS.md`).
- Assets load through the accessors in `examples/assets/manifest.ts`, such as `model('gltf.Avocado')` or `texture('pixijs.Bunny')`, which give the URL of the downloaded copy under `/mirror/`. `/test-assets/` serves the files committed in `examples/assets`.

## Opening a scene

`npm run shot -- playground/<id>` screenshots a scene on WebGPU and on WebGL at 1280 × 720; `example/<id>` shoots an example by its folder name. It serves the playground itself on a free port and stops it after, so it needs no `npm start` and runs beside other checkouts. It prints each PNG's path with the page's console errors and warnings under it, and `FAIL` for a scene that never comes up. Query parameters for the scene go after the ID:

```sh
npm run shot -- 'playground/pr-92?bias=old' 'playground/pr-92?bias=new' --renderer webgpu
```

- `--renderer webgpu` or `--renderer webgl` shoots one renderer.
- `--out <dir>` writes somewhere other than `.temp/shots/`, such as a folder for the shots before a change.
- `--wait <ms>` shoots later. The shot comes 480 ms after the scene is up. A playground scene is up when its default export resolves, so await its assets there; an example is up when its loading screen leaves. The page runs on Playwright's fake clock, so every run shoots the same frame.

To look at a scene yourself, `npm start`, then open it:

- In the playground UI: `http://localhost:5173/?tab=playground&scene=<id>&renderer=webgpu`. Switch to `renderer=webgl` to compare the backends.
- On its own, with no UI around it: `http://localhost:5173/scene-frame.html?type=playground&id=<id>&renderer=webgpu`. `type=example` opens an example by its folder or file name. `src/scene-frame-entry.ts` reads these parameters.
- Beside another checkout's playground: `npm start -- --port 5174 --strictPort`. `--strictPort` stops with an error when the port is taken, instead of moving to the next one.
- In a headless Chromium of your own: launch it with `--enable-gpu --enable-unsafe-webgpu`, as `npm run shot` does. Without them a WebGPU screenshot comes out blank.
- On a phone: `npm start -- --host`. WebGPU needs HTTPS off `localhost`; `vite.config.ts` covers the certificate and tunnel options beside `PLAYGROUND_HTTPS_KEY`.

The Tests tab runs the visual test scenes too, but at 256x256, so its pictures don't match the test suite's reference images.
