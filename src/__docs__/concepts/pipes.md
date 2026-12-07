---
title: Draw pipes
description: Draw what the view's meshes can't with a pipe of your own, and pick how much of its shader the engine writes.
category: core-concepts
---

# Draw pipes

A {@link DrawPipe} is one source of draws in a {@link View3D}. The view draws its meshes through a pipe of the engine's own, and you add yours with the {@link View3DOptions#pipes | pipes} option. A pipe draws in the view's own passes, into the targets they bind, so it shares the depth buffer, the shadow maps and the post effects with the meshes. {@link GrassPipe} is one: a field of grass blades with no mesh for any of them.

```ts
import { Material3D, View3D } from '@pixi/3d';
import { GrassPipe } from '@pixi/3d/extras';

const grass = new GrassPipe({ material: new Material3D({ baseColor: 0x7fb24a, doubleSided: true }) });
const view3d = new View3D({ pipes: [grass] });
```

A view takes its pipes only when you make it.

## Three steps

A pipe brings its own geometry and its own shader, and draws with pixi's `renderer.encoder`. How much of that shader the engine writes for you is a choice of three steps:

| Step            | What you call              | What the engine adds                                                                                                                  | Use it for                                                                                                      |
| --------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Raw             | Nothing: any pixi `Shader` | Nothing. Your shader declares everything it reads, the camera included                                                                | A shader you already have                                                                                       |
| View shader     | `compileViewShader`        | The view's `global` and `camera` bind groups, which your code reads without declaring                                                 | Unlit drawing in the scene, such as a ground grid or helper lines                                               |
| Material shader | `compileMaterialShader`    | A material's whole shader around a vertex stage of yours: its colour, lighting, shadows, fog and tone mapping, and each pass's output | Anything that should look part of the scene. The view's meshes compile through the same code, and grass uses it |

Both calls are on `renderer.material3d`, on WebGPU and on WebGL, and their reference pages have a full example each.

### Raw

Bind the pass's camera rather than copying its matrix into uniforms of your own. On WebGPU a frame's draws all run after its last uniform write, so a copied matrix draws every camera from the last one written.

```ts
class MyPipe implements DrawPipe {
  public readonly modes = DrawModeBit.SHADED;

  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE;
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.OPAQUE) return;

    myShader.groups[0] = draw.cameraData.bindGroup;
    session.renderer.encoder.draw({ geometry: myGeometry, shader: myShader, state: myState });
  }

  public renderableCount(): number {
    return 0;
  }

  public renderableBounds(): void {}
}
```

### View shader

The shader belongs to one renderer and doesn't cache, so compile it once and keep it. Groups 0 and 1 are the view's, and the rest are yours.

```ts
import type { Shader } from 'pixi.js';

let gridShader: Shader | null = null;

function drawGrid(draw: PipeDraw, session: RenderSession): void {
  gridShader ??= session.renderer.material3d.compileViewShader([gridBit], gridTemplate);
  gridShader.groups[0] = session.globalBindGroup;
  gridShader.groups[1] = draw.cameraData.bindGroup;
  gridShader.groups[2] = gridBindGroup;
  session.renderer.encoder.draw({ geometry: gridGeometry, shader: gridShader, state: gridState });
}
```

### Material shader

Your bits bring the vertex stage, and {@link MaterialShaderInputs} names the attributes your geometry carries. The call compiles every time, so keep the shader per pass. Drop it in your pipe's {@link DrawPipe#onShaderSettingsChanged | onShaderSettingsChanged}, which the view calls when its fog, lights or shadows change, and after you change what the material is made of, such as its `alphaMode`. Materials of one kind share a shader, so `bindMaterial` binds yours before each draw.

```ts
import type { Shader } from 'pixi.js';

const groundInputs: MaterialShaderInputs = { uv: 'float32x2' };
let groundShader: Shader | null = null;

function onShaderSettingsChanged(): void {
  groundShader = null;
}

function drawGround(draw: PipeDraw, session: RenderSession): void {
  const material3d = session.renderer.material3d;

  groundShader ??= material3d.compileMaterialShader(groundMaterial, draw.passBit, session, groundBits, groundInputs);
  material3d.bindMaterial(groundShader, groundMaterial);

  groundShader.groups[0] = session.globalBindGroup;
  groundShader.groups[1] = draw.cameraData.bindGroup;
  groundShader.groups[2] = groundBindGroup;
  session.renderer.encoder.draw({ geometry: groundGeometry, shader: groundShader, state: groundMaterial.state });
}
```

## Every pipe picks its passes

The view treats its own mesh pipe and yours alike. Each pipe says where it draws:

- {@link DrawPipe#modes | modes} picks the kinds of pass that call it: {@link DrawModeBit.SHADED} for the colour passes and {@link DrawModeBit.DEPTH} for shadow maps.
- {@link DrawPipe#hasDraws | hasDraws} says whether the pipe has anything in a pass. A pass that no pipe has anything in doesn't run, so this is how a pipe brings a pass into the frame. The mesh pipe answers from the passes its meshes are in.
- {@link DrawPipe#draw | draw} runs in every pass of the pipe's modes, whatever `hasDraws` answered, so return early in a pass the pipe doesn't draw in.

A pipe that casts shadows also answers {@link DrawPipe#renderableCount | renderableCount} and {@link DrawPipe#renderableBounds | renderableBounds}, which a directional light reads to fit its shadow around what casts.

## Next steps

- [How a frame renders](./rendering.md): the passes a pipe draws in, and their order.
- [Grass](/3d/examples?example=instancing_grass): a `GrassPipe` field under a floating logo, casting blade-shaped shadows.
