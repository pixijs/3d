# Architecture

Where each cross-file contract starts. Read on from the entry point a line names.

## Code layout

- **Backends.** A difference between the backends is deliberate when its JSDoc says so, as with `GeometryAtlas.rebaseIndices` and culling.
- **Entry points.** Extensions register only in `init.ts` files, which `package.json` lists in `sideEffects`. `scripts/build/index.mts` generates the folder barrels. `src/core/gl` and `src/core/gpu` get their own, which their `init.ts` re-exports as `@pixi/3d/webgl` and `@pixi/3d/webgpu`. No other barrel exports them, so each backend stays in the lazy chunk its `init.ts` fronts; `npm run test:bundle` checks the split with rolldown and esbuild.
- **Renderers.** A view renders with one renderer at a time; destroying that renderer unloads the view, so another can draw it.

## A frame

- **Order.** `View3DPipeGpu.execute` and `View3DPipeGl.execute` run one view's frame top to bottom: `View3D._ensureInitialized`, which builds the graph when needed and sets the `RenderGraph.resolution` that `prepareCamera` reads, then `updateView3DScene`, store uploads, lights and globals, then the render graph.
- **Camera.** `prepareCamera` builds each camera once per `RenderSession`, for the target it draws into.
  - `CameraData.set` edits only the camera's GPU copy of its matrices (`toGpuMatrix`): jitter, then the target's Y flip, then the WebGPU depth remap. The camera's own `projection`, `viewProjection` and `frustum`, which culling and the shadow cascades read, stay free of the jitter.
  - `syncFromCamera` also turns the camera's previous `viewProjection` into a GPU matrix the same way, with this render's jitter and target, as `uPreviousViewProjectionMatrix`. The jitter cancels when a shader subtracts the two positions.
- **Render graph.**
  - `createDefaultGraph3D` (`src/scene/utils/`) declares the default passes in run order, and `RenderGraph` compiles and runs them.
  - A pass whose work leaves the graph, such as a readback, calls `PassBuilder.sideEffect`, or the graph drops it.
  - A pass that binds a graph texture itself, such as raw WebGPU compute, gets it in `render` from `RenderGraph.getTexture`, which throws by name outside the texture's lifetime.
  - Every transient takes the front-face winding of the view's default target. `RenderGraph.execute` records that target's front-face inversion as `RenderSession.defaultFrontFaceInverted`, and `FullscreenPass` compares its bound target with it to flip V, so a copy lands upright in a texture the app imported.
  - `View3DGCRegistry` relays pixi's `TexturePool` `evict` event to each view's graph, which puts the placeholders back in every transient binding it made. `RenderGraph.destroy` does the same before it destroys its passes.
- **Scene resolution.**
  - `View3D._ensureInitialized` requests composite mode while the scene's resolution differs from the target's. When the request changes, it rebuilds the graph, except when the graph already composites and the new request is composite mode.
  - It sets `RenderGraph.resolution` every frame: the scene's resolution when the graph composites, otherwise the target's. Every graph texture whose `resolution` is `'inherit'` (the scene pair, the opaque copies, the scene outputs, effect textures) follows it, so a scene pass's attachments stay one size and only the last draw onto the screen works at the view's full size.
  - A texture's `resolutionScale` multiplies its resolution, inherited or a number, in `RenderGraph._describe`, so an effect texture can stay a fraction of the scene. `RenderGraphOptions.sceneColor` and `sceneDepth` can't take one, since `RenderGraph.sceneViewport` sizes the scene unscaled and `prepareCamera` relies on that.
  - For a camera that draws into the view, `prepareCamera` takes `uViewportUVScale` from `RenderGraph.sceneViewport`, and `cameraFrameToPhysicalViewport` places insets at the scene's resolution, not the screen's.
  - The last draw onto the screen in a composite view, the `OutputPass` or the last effect's, is a `FullscreenPass`, whose input clamp (`RenderGraph._inputClamp`) keeps the stretched draw half a texel inside the scene.
- **Tone curve.**
  - `'custom'` tone mapping runs no curve anywhere. Otherwise `RenderGraph.sceneIsLinear` picks where it runs: in a linear scene a pass in the graph applies it, and otherwise the material and sky shaders end with it.
  - `createDefaultGraph3D` makes the scene `rgba16float` while a `'beforeToneMapping'` effect is enabled, and adds an `OutputPass` after the last of them to apply the curve, except under `'custom'`.
  - `View3D._ensureInitialized` reads `sceneIsLinear` after each graph build and sets `_toneMappingBit`, which the material systems and `BackgroundPass` end their shaders with: the view's curve, or `null` when the shaders don't apply it. A material with `_skipsToneCurve`, such as the portal, ends with `srgbEncodeBit` instead.
  - In a linear scene, a camera with a render texture draws in the scene's format too (`RenderGraph._cameraTargetFormat`). When its texture has another format, `View3DPipe.outputColor` writes the picture into it through `ColorOutputDraw`, which ends its shader with `toneOutputBits` as `OutputPass` does. Those bits apply the view's curve when the texture's format isn't linear.
  - A shader that reads the scene colour back as light takes `decodeToLinearBit(_toneMappingBit !== null)`, as the material systems give every lit material.
- **Scene outputs.**
  - A `SceneOutput` is a texture the scene draw writes besides its colour. It's a plain object known by its name, as a `ShaderBit` is, and `sameSceneOutput` lets two copies with one name and the same content count as one.
  - Core defines none: the outputs in `src/extras/scene-outputs` are built the way an app builds its own.
  - A pass lists the outputs it needs in `Pass3D.requiredOutputs`. `createDefaultGraph3D` collects them from its enabled passes, adds any `options.sceneOutputs` (`collectSceneOutputs`) and goes composite. `RenderGraph` creates a texture per output, at the scene colour's size and sample count, behind `getSceneOutput`.
  - Each scene pass the default graph gives `attachedOutputs` attaches them after its colour (`_writeTarget`), and gives its materials the bit each output names for that pass (`RenderPass.materialBits`, from `materialBitsFor`). `BlendedRefractionPass` gets none, so blended refraction writes no outputs.
  - A material on the engine's template compiles against its pass's output locations and, when the pass attaches outputs, its `materialBits` (`addPassMaterialBits`, through `View3D.passByBit`). Its own bits can write an output by name too; a material with its own template writes its colour alone.
  - On an antialiased canvas the outputs are multisampled with the scene and resolved with it, by averaging. `createDefaultGraph3D` draws the scene single-sample while any output's format can't be resolved that way (`isResolvableFormat`).
  - The graph resolves a multisampled colour after its last writer, and also after an earlier writer when a pass samples it before the next write (`AddedPass.resolvesColor`), so an `'afterOpaque'` reader sees this frame's values on WebGL too.
  - On a target with several attachments, each one clears or loads on its own and takes its output's clear value (`RenderGraph._setColorAttachments`). `assertColorAttachmentLimits` checks the GPU's caps on the first `resolve` after each compile, before anything is acquired.
  - Mistakes that would reach the GPU as raw errors throw first: `assertSceneOutput` checks an output on first sight, including a `transparent` bit that writes a float or normalized output as less than a `vec4`.
  - `SceneOutput` and `velocityOutput` have the rules: who writes an output, blending, clear values, limits, and velocity's units and sign.

## Shaders

- **Material to shader.**
  - A material lists its bits in `getPrimaryDescriptor`. The material system's `ensurePassShader` resolves a mesh's shader for each pass it is in and writes it into the mesh's `_passCache`. On the material's main pass it wraps those bits in the mesh's and the view's bits. A pass with a `level` keeps the bits up to that `ShaderBit.level` and adds its own. A pass whose shader brings a template compiles that template, even at a `level`, with its own bits and the ones `compileShader` adds for the mesh.
  - The geometry's `extraBits` go after the billboard bit and ahead of the material's bits. A pass with a level filters them as it does the material's bits, and a pass's shader that brings its own template gets none.
  - A mesh keeps the shader until an input that picks a bit changes (`MeshPassCache.isStaleFor`). `bit.name` is the shader cache identity.
  - The shader compiler adds each bit a bit `requires` once, ahead of the first bit that asked, and returns the full list as `bits`.
  - The textures plugins (`createTexturesPluginGpu`, `createTexturesPluginGl`) give each texture that a bit declares its sample functions and a fragment local, such as `sampleOcclusion` and `occlusionUV`. The local reads `vUV1` for a slot paired with the second UV set once a listed bit declares it, as `getUvs1Bit` does on a geometry with that set, and `vUV` otherwise. The material systems pass the material's UV sets in `ShaderCompilerContext.inputs`, and add them to the shader cache key, only then.
  - `layoutBit` declares `vUV` on every shader built from the material's bits. On a pass's own template only the pass's bits can, and the plugins leave out a local whose varying no bit declares.
  - A bit writes the colour outputs it declares through the `outputs` local, as the material templates write `outputs.color`. `ShaderDescriptor.outputLocations` lists the ones that reach the GPU. A declared output the list leaves out stays in the internal `Outputs` struct, and the WGSL or GLSL compiler drops its write. `wgslFragmentOutputsPlugin` and `glslFragmentOutputsPlugin` generate the `Outputs` struct and the located outputs, and only for templates that have the output slots.
- **Caches.** A new variant input joins the key of every cache it affects; start from the material systems' `compileShader`, `MeshPassCache.isStaleFor` and `src/core/batcher/updateMesh3DKeys.ts`.

## Draws

- **Batching.**
  - In a pass sorted by key, renderables sort by the `_sortKey` that `updateMesh3DKeys` lays out, and `Mesh3DBatcher` (WebGPU) or `Mesh3DBatcherGl` (WebGL) walks that order once.
  - A run is a stretch of rows with one batch key and one texture set (`BaseMaterial3D._textureSetId`, compared where the material changes).
  - On both backends, a run draws a command each time its material changes, bound to the material's own group (`BaseMaterial3D._getBindGroup`), until that would come to more than `MERGE_THRESHOLD` commands. Past that it draws as one merged command with the pass entry's `mergedShader`, each instance reading its material row from the store's texture.
  - A draw binds the mesh's material at group 2 when its shader reads the material's fields or textures. `compileShader` works that out, and each mesh keeps it per pass as `MeshPassCache.bindsMaterial`. A draw whose shader reads neither, such as a plain caster's in the shadow pass, binds no material there, and its runs break on the batch key alone.
- **Culling.**
  - On WebGPU, `resolveCullProducer` (`src/core/cull.ts`) turns the `cull` option of a `View3D` or `BatchedMesh3D` into what each pass uses, and the pass writes a batch's survivors into its `CullResult`, held in `CullResults`. `'gpu'` runs a compute pass (`ComputeSystemGpu.dispatch`), `'cpu'` a JavaScript frustum test (`produceCpuCompaction`), and `'off'` only drops hidden instances.
  - On WebGL, `Mesh3DBatcherGl` culls while it compacts its index texture, in JavaScript for both `'cpu'` and `'gpu'`.
- **Pass membership.** Hiding a mesh keeps it in its passes.
- **Membership edits.**
  - In a pass sorted by key that caches its draws, each draw command owns its members once it is built. A mesh joining, leaving or changing kind edits them (`DrawList.add`, `remove`, `move`).
  - `DrawList.applyEdits`, at the end of the scene update, gives each joiner the command that draws its kind, compared exactly, or a tail command for its kind after the built ones, which later joiners of that kind share.
  - In such a pass, only a rebuild sorts the sorted view again. A variant change on the same material, or geometry packed again after leaving its atlas range, rebuilds the lists instead of editing them (`rebuildsLists` in `updateView3DScene`); swapping the material is an edit.
- **Invalidation.**
  - A reallocated shared store (`bufferVersion`, checked in `detectSharedCacheInvalidation`) rebuilds every batch's draw commands.
  - A mesh's `_batchDirty` re-keys it and re-checks its shaders (`MeshPassCache.isStaleFor`), and `_storeDirty` rewrites its store row. Raise them through `Mesh3D._markBatchDirty` and `_markStoreDirty`, which also queue the mesh, because `updateView3DScene` reads the flags, and `renderPassMask`, only on queued meshes.
  - A change on a shared geometry or material reaches its scene meshes through the resource's `_meshes` list; a `BatchedMesh3D` slot sees it only once something dirties the slot, such as `invalidate`. A material variant change bumps the material's `_descriptorDirtyId`, which each mesh compares with its own last-seen value, never a shared flag the first reader clears.
  - In a pass sorted by distance, a draw list also rebuilds when its sort bumps the list's `view.orderDirtyId` (`DrawList.isOrderStale`). Bumping `drawDirtyId` every frame rebuilds the draw lists it touches every frame, and bumping `bundleDirtyId` re-records their bundles.
- **Resource events.**
  - Draw lists listen to pixi resources; meshes and materials don't. A list adds one `change` listener to each buffer and texture source a build records, and one `styleChange` listener to each texture source. It skips engine-owned `Buffer3D`s, such as the atlas's vertex and index buffers, and the shared default textures.
  - A material's bind groups hold their resources unwatched. Only `BaseMaterial3D._refreshTextureBindings` changes their textures and styles. A rebuild's walk runs it as it meets the material, but only when `textureDirtyId` moved, and so does recording a tail command. A slot swap to a different texture source drops the material's groups instead, and the next ones are built from its current slots.
  - Mesh or material code that needs to see a resource change joins the draw list's captures instead of adding its own listener. One listener per object on a shared resource makes teardown N², because pixi's emitter rebuilds its listener list on every removal.
  - The exception is `Sprite3D`, which follows pixi's 2D `Sprite`: a sprite listens to its texture's `update` only when the texture is `dynamic`.
