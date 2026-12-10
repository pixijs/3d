import 'pixi.js/browser';
import { getApp, renderFrame } from '@test-utils';
import type { FederatedPointerEvent, Renderer } from 'pixi.js';
import { Container, EventBoundary, FederatedPointerEvent as PixiPointerEvent, Rectangle } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { updateCameraProjectionForView } from '~/core/prepareCamera';
import { OrbitCamera } from '~/extras/cameras/OrbitCamera';
import type { TransformGizmoOptions } from '~/extras/gizmos/TransformGizmo';
import { TransformGizmo } from '~/extras/gizmos/TransformGizmo';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import type { Geometry3D } from '~/geometry/Geometry3D';
import type { BaseMaterial3D } from '~/materials/BaseMaterial3D';
import { Material3D } from '~/materials/pbr/Material3D';
import type { PointData3D } from '~/math/vector/PointData3D';
import { Container3D } from '~/scene/Container3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { updateView3DTransforms } from '~/scene/utils/updateView3DTransforms';
import { View3D } from '~/scene/View3D';

const SIZE = { width: 800, height: 600 };
const CENTER = { x: 400, y: 300 };
const ARROW = 100;

function makeView(): View3D {
  const view = new View3D({ ...SIZE });

  view.camera.position.set(0, 0, 10);

  return view;
}

let nativeId = 0;

function pointer(x: number, y: number, overrides: Partial<FederatedPointerEvent> = {}): FederatedPointerEvent {
  return {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: 0,
    global: { x, y },
    nativeEvent: { id: nativeId++ },
    stopPropagation: () => {},
    ...overrides,
  } as unknown as FederatedPointerEvent;
}

function drag(gizmo: TransformGizmo, from: { x: number; y: number }, ...to: { x: number; y: number }[]): void {
  const view = gizmo.view;

  view.emit('pointerdowncapture', pointer(from.x, from.y));
  for (const point of to) view.emit('globalpointermove', pointer(point.x, point.y, { buttons: 1 }));
  const end = to[to.length - 1] ?? from;
  view.emit('pointerupcapture', pointer(end.x, end.y));
}

function onZRing(degrees: number, radius = ARROW): { x: number; y: number } {
  const radians = (degrees * Math.PI) / 180;

  return { x: CENTER.x + radius * Math.cos(radians), y: CENTER.y - radius * Math.sin(radians) };
}

function screenOf(view: View3D, node: Container3D): { x: number; y: number } {
  return view.worldToScreen(node.getGlobalPosition())!;
}

function shown(node: Container3D, root: Container3D): boolean {
  for (let at: Container3D | null = node; at && at !== root; at = at.parent) {
    if (!at.visible) return false;
  }

  return true;
}

function paintAt(gizmo: TransformGizmo, point: PointData3D): { color: number; alpha: number } {
  let nearest: Mesh3D | null = null;
  let best = Infinity;

  gizmo.update();
  gizmo.root.traverse((node) => {
    if (!(node instanceof Mesh3D) || !shown(node, gizmo.root)) return;
    const at = gizmo.root.toLocal(node.getGlobalPosition());
    const distance = Math.hypot(at.x - point.x, at.y - point.y, at.z - point.z);

    if (distance < best) {
      best = distance;
      nearest = node;
    }
  });

  const { baseColor, alpha } = nearest!.material;

  return { color: baseColor, alpha };
}

const X_HEAD = { x: 0.9, y: 0, z: 0 };
const Y_HEAD = { x: 0, y: 0.9, z: 0 };
const XY_SQUARE = { x: 0.33, y: 0.33, z: 0 };
const MIDDLE = { x: 0, y: 0, z: 0 };

describe('TransformGizmo', () => {
  const created: TransformGizmo[] = [];
  const make = (options: Partial<TransformGizmoOptions> = {}): { gizmo: TransformGizmo; target: Container3D } => {
    const view = makeView();
    const target = new Container3D({ parent: view.root });
    const gizmo = new TransformGizmo({ view, target, size: ARROW, autoUpdate: false, ...options });

    created.push(gizmo);

    return { gizmo, target };
  };

  afterEach(() => {
    for (const gizmo of created) gizmo.destroy();
    created.length = 0;
  });

  describe('size on screen', () => {
    function arrowLength(gizmo: TransformGizmo): number {
      gizmo.update();
      const tip = gizmo.view.worldToScreen(gizmo.root.toGlobal({ x: 1, y: 0, z: 0 }))!;
      const center = gizmo.view.worldToScreen(gizmo.root.toGlobal({ x: 0, y: 0, z: 0 }))!;

      return Math.hypot(tip.x - center.x, tip.y - center.y);
    }

    it('keeps an arrow `size` pixels long however far the camera is', () => {
      const { gizmo } = make();

      expect(arrowLength(gizmo)).toBeCloseTo(ARROW, 3);
      gizmo.view.camera.position.set(0, 0, 60);
      expect(arrowLength(gizmo)).toBeCloseTo(ARROW, 3);
    });

    it('keeps an arrow `size` pixels long under an orthographic camera at any zoom', () => {
      const { gizmo } = make();
      const camera = gizmo.view.camera;

      camera.useOrthographic(4);
      expect(arrowLength(gizmo)).toBeCloseTo(ARROW, 3);
      camera.zoom = 3;
      expect(arrowLength(gizmo)).toBeCloseTo(ARROW, 3);
    });

    it('keeps an arrow `size` world units long with fixedSize off, so it shrinks on screen as the camera backs off', () => {
      const { gizmo } = make({ fixedSize: false, size: 2 });
      const near = arrowLength(gizmo);

      expect(gizmo.root.toGlobal({ x: 1, y: 0, z: 0 }).x).toBeCloseTo(2, 6);
      gizmo.view.camera.position.set(0, 0, 20);
      expect(arrowLength(gizmo)).toBeCloseTo(near / 2, 3);
    });

    it('still grabs a handle only within 8 px of it with fixedSize off', () => {
      const { gizmo } = make({ fixedSize: false, size: 2 });

      gizmo.update();
      const onArrow = gizmo.view.worldToScreen({ x: 1.2, y: 0, z: 0 })!;

      gizmo.view.emit('globalpointermove', pointer(onArrow.x, onArrow.y - 20));
      expect(gizmo.axis).toBeNull();
      gizmo.view.emit('globalpointermove', pointer(onArrow.x, onArrow.y - 4));
      expect(gizmo.axis).toBe('x');
    });

    it('hides while it has no target, and shows once it gets one', () => {
      const { gizmo, target } = make({ target: null });

      gizmo.update();
      expect(gizmo.root.visible).toBe(false);
      gizmo.target = target;
      gizmo.update();
      expect(gizmo.root.visible).toBe(true);
    });
  });

  describe('translate', () => {
    it('moves the target along x alone, keeping it under the pointer, and reports start, change and end', () => {
      const { gizmo, target } = make();
      const events: string[] = [];

      gizmo.on('start', () => events.push('start'));
      gizmo.on('change', () => events.push('change'));
      gizmo.on('end', () => events.push('end'));

      drag(gizmo, { x: 460, y: 300 }, { x: 510, y: 340 });

      expect(target.position.y).toBe(0);
      expect(target.position.z).toBe(0);
      expect(screenOf(gizmo.view, target).x).toBeCloseTo(CENTER.x + 50, 3);
      expect(events).toEqual(['start', 'change', 'end']);
    });

    it("follows the target's own axes in local space", () => {
      const { gizmo, target } = make({ space: 'local' });

      target.rotation.z = Math.PI / 2;
      drag(gizmo, { x: 400, y: 240 }, { x: 430, y: 190 });

      expect(target.position.x).toBeCloseTo(0, 6);
      expect(screenOf(gizmo.view, target).y).toBeCloseTo(CENTER.y - 50, 3);
    });

    it('moves a target under a moved parent by the same world distance', () => {
      const { gizmo, target } = make();
      const parent = new Container3D({ parent: gizmo.view.root, position: { x: 0, y: 0, z: 0 }, scale: 2 });

      parent.addChild(target);
      drag(gizmo, { x: 460, y: 300 }, { x: 510, y: 300 });

      expect(screenOf(gizmo.view, target).x).toBeCloseTo(CENTER.x + 50, 3);
    });

    it('moves across the screen from the centre handle', () => {
      const { gizmo, target } = make();

      drag(gizmo, CENTER, { x: 430, y: 280 });

      const at = screenOf(gizmo.view, target);

      expect(at.x).toBeCloseTo(430, 3);
      expect(at.y).toBeCloseTo(280, 3);
      expect(target.position.z).toBeCloseTo(0, 6);
    });

    it('lands the world position on the translationSnap grid', () => {
      const { gizmo, target } = make({ translationSnap: 0.5 });

      drag(gizmo, { x: 460, y: 300 }, { x: 517, y: 300 });

      expect(target.position.x / 0.5).toBeCloseTo(Math.round(target.position.x / 0.5), 6);
      expect(target.position.x).toBeGreaterThan(0);
    });
  });

  describe('rotate', () => {
    it('turns the target about z as the pointer goes round the z ring', () => {
      const { gizmo, target } = make({ mode: 'rotate' });

      drag(gizmo, onZRing(45), onZRing(90), onZRing(135));

      expect(target.quaternion.x).toBeCloseTo(0, 6);
      expect(target.quaternion.y).toBeCloseTo(0, 6);
      expect(target.quaternion.z).toBeCloseTo(Math.SQRT1_2, 3);
      expect(target.quaternion.w).toBeCloseTo(Math.SQRT1_2, 3);
    });

    it('turns in whole rotationSnap steps from where the drag began', () => {
      const { gizmo, target } = make({ mode: 'rotate', rotationSnap: Math.PI / 4 });

      target.rotation.z = 0.1;
      drag(gizmo, onZRing(45), onZRing(85));

      const turned = 2 * Math.atan2(target.quaternion.z, target.quaternion.w) - 0.1;

      expect(turned).toBeCloseTo(Math.PI / 4, 6);
    });

    it('turns an edge-on ring by dragging along it', () => {
      const { gizmo, target } = make({ mode: 'rotate' });

      drag(gizmo, { x: 400, y: 230 }, { x: 400, y: 260 });

      expect(target.quaternion.x).toBeGreaterThan(0.05);
      expect(target.quaternion.y).toBeCloseTo(0, 6);
      expect(target.quaternion.z).toBeCloseTo(0, 6);
    });

    describe("a ring's far half", () => {
      const CAMERA = { x: 6, y: 4, z: 8 };
      const RINGS = [
        { name: 'x', at: (a: number) => ({ x: 0, y: Math.cos(a), z: Math.sin(a) }) },
        { name: 'y', at: (a: number) => ({ x: Math.cos(a), y: 0, z: Math.sin(a) }) },
        { name: 'z', at: (a: number) => ({ x: Math.cos(a), y: Math.sin(a), z: 0 }) },
      ] as const;
      const ANGLES = Array.from({ length: 720 }, (_, i) => (i / 720) * Math.PI * 2);

      function towardCamera(ring: number, a: number): number {
        const p = RINGS[ring].at(a);

        return (p.x * CAMERA.x + p.y * CAMERA.y + p.z * CAMERA.z) / Math.hypot(CAMERA.x, CAMERA.y, CAMERA.z);
      }

      it('loses to a near half within reach of the pointer, and is grabbed where no near half is', () => {
        const { gizmo } = make({ mode: 'rotate' });

        gizmo.view.camera.position.set(CAMERA.x, CAMERA.y, CAMERA.z);
        gizmo.view.camera.lookAt({ x: 0, y: 0, z: 0 });
        gizmo.update();

        const scale = gizmo.root.scale.x;
        const onScreen = (ring: number, a: number) => {
          const p = RINGS[ring].at(a);

          return gizmo.view.worldToScreen({ x: p.x * scale, y: p.y * scale, z: p.z * scale })!;
        };
        const gapToNearHalf = (ring: number, at: { x: number; y: number }) =>
          Math.min(
            ...ANGLES.filter((a) => towardCamera(ring, a) > 0.2).map((a) => {
              const p = onScreen(ring, a);

              return Math.hypot(p.x - at.x, p.y - at.y);
            }),
          );
        let contested: { x: number; y: number; winner: string } | null = null;
        let alone: { x: number; y: number; ring: string } | null = null;

        for (let ring = 0; ring < 3; ring++) {
          for (const a of ANGLES.filter((angle) => towardCamera(ring, angle) < -0.2)) {
            const at = onScreen(ring, a);
            const gaps = [0, 1, 2].map((other) => gapToNearHalf(other, at));
            const gap = Math.min(...gaps);

            if (!contested && gap > 3 && gap < 5)
              contested = { x: at.x, y: at.y, winner: RINGS[gaps.indexOf(gap)].name };
            if (!alone && gap > 20) alone = { x: at.x, y: at.y, ring: RINGS[ring].name };
          }
        }

        gizmo.view.emit('globalpointermove', pointer(contested!.x, contested!.y));
        expect(gizmo.axis, 'a near half 3 to 5 px off wins over the far half under the pointer').toBe(
          contested!.winner,
        );
        gizmo.view.emit('globalpointermove', pointer(alone!.x, alone!.y));
        expect(gizmo.axis, 'a far half with no near half in reach').toBe(alone!.ring);
      });
    });

    it('turns about the line of sight from the outer ring', () => {
      const { gizmo, target } = make({ mode: 'rotate' });
      const outer = 1.22 * ARROW;

      drag(gizmo, onZRing(0, outer), onZRing(90, outer));

      expect(target.quaternion.z).toBeCloseTo(Math.SQRT1_2, 2);
    });
  });

  describe('scale', () => {
    it('scales x by how much farther from the centre the pointer is than where it pressed', () => {
      const { gizmo, target } = make({ mode: 'scale' });

      drag(gizmo, { x: 460, y: 300 }, { x: 520, y: 300 });

      expect(target.scale.x).toBeCloseTo(2, 3);
      expect(target.scale.y).toBe(1);
      expect(target.scale.z).toBe(1);
    });

    it('scales every axis evenly from the centre, doubling for each `size` dragged right or up', () => {
      const { gizmo, target } = make({ mode: 'scale' });

      drag(gizmo, CENTER, { x: CENTER.x + ARROW / 2, y: CENTER.y - ARROW / 2 });

      expect(target.scale.x).toBeCloseTo(2, 6);
      expect(target.scale.y).toBeCloseTo(2, 6);
      expect(target.scale.z).toBeCloseTo(2, 6);
    });

    it('snaps to scaleSnap steps and never to zero', () => {
      const { gizmo, target } = make({ mode: 'scale', scaleSnap: 0.25 });

      drag(gizmo, { x: 460, y: 300 }, { x: 503, y: 300 });
      expect(target.scale.x).toBe(1.75);

      drag(gizmo, { x: 470, y: 300 }, { x: 401, y: 300 });
      expect(target.scale.x).toBe(0.25);
    });
  });

  describe('pointer', () => {
    it('names the handle under a mouse, and nothing once it leaves', () => {
      const { gizmo } = make();

      gizmo.view.emit('globalpointermove', pointer(400, 240));
      expect(gizmo.axis).toBe('y');
      gizmo.view.emit('globalpointermove', pointer(250, 450));
      expect(gizmo.axis).toBeNull();
    });

    it('ignores presses while disabled, and presses away from every handle', () => {
      const { gizmo, target } = make({ enabled: false });

      drag(gizmo, { x: 460, y: 300 }, { x: 510, y: 300 });
      gizmo.enabled = true;
      drag(gizmo, { x: 250, y: 450 }, { x: 300, y: 450 });

      expect(target.position.x).toBe(0);
      expect(gizmo.dragging).toBe(false);
    });
  });

  describe('colours', () => {
    it("draws three.js's colours: solid red and green arrows, a half-opacity square and a faint white centre", () => {
      const { gizmo } = make();

      expect(paintAt(gizmo, X_HEAD)).toEqual({ color: 0xff0000, alpha: 1 });
      expect(paintAt(gizmo, Y_HEAD)).toEqual({ color: 0x00ff00, alpha: 1 });
      expect(paintAt(gizmo, XY_SQUARE)).toEqual({ color: 0x0000ff, alpha: 0.5 });
      expect(paintAt(gizmo, MIDDLE)).toEqual({ color: 0xffffff, alpha: 0.25 });
    });

    it('lights a hovered square solid yellow, with the arrows it moves along, as three.js does', () => {
      const { gizmo } = make();

      gizmo.view.emit('globalpointermove', pointer(433, 267));

      expect(gizmo.axis).toBe('xy');
      expect(paintAt(gizmo, XY_SQUARE)).toEqual({ color: 0xffff00, alpha: 1 });
      expect(paintAt(gizmo, X_HEAD)).toEqual({ color: 0xffff00, alpha: 1 });
      expect(paintAt(gizmo, Y_HEAD)).toEqual({ color: 0xffff00, alpha: 1 });
      expect(paintAt(gizmo, MIDDLE)).toEqual({ color: 0xffffff, alpha: 0.25 });
    });

    it('keeps the other handles as they are while one is held', () => {
      const { gizmo } = make();

      gizmo.view.emit('pointerdowncapture', pointer(460, 300));

      expect(gizmo.dragging).toBe(true);
      expect(paintAt(gizmo, X_HEAD)).toEqual({ color: 0xffff00, alpha: 1 });
      expect(paintAt(gizmo, Y_HEAD)).toEqual({ color: 0x00ff00, alpha: 1 });
      expect(paintAt(gizmo, XY_SQUARE)).toEqual({ color: 0x0000ff, alpha: 0.5 });
    });

    it('takes colours from the option and the property, keeping those left out', () => {
      const { gizmo } = make({ colors: { x: 'white' } });

      expect(paintAt(gizmo, X_HEAD).color).toBe(0xffffff);
      expect(paintAt(gizmo, Y_HEAD).color).toBe(0x00ff00);

      gizmo.colors = { active: 0xff8800 };
      gizmo.view.emit('globalpointermove', pointer(400, 240));

      expect(paintAt(gizmo, Y_HEAD).color).toBe(0xff8800);
      expect(gizmo.colors).toEqual({ x: 'white', y: 0x00ff00, z: 0x0000ff, active: 0xff8800 });
    });

    for (const preference of ['webgl', 'webgpu'] as const) {
      it(`draws them exactly under the view's ACES curve and exposure 2 on ${preference}`, async () => {
        const size = 256;
        const app = await getApp<Renderer>({
          id: `gizmo-colours-${preference}`,
          appOptions: { preference, width: size, height: size, resolution: 1, backgroundColor: 0x000000 },
        });
        const view3d = new View3D({ width: size, height: size, toneMapping: 'aces', exposure: 2 });
        const target = new Container3D({ parent: view3d.root });
        const gizmo = new TransformGizmo({ view: view3d, target, size: 80, autoUpdate: false });

        try {
          app.stage.addChild(view3d);
          view3d.camera.position.set(0, 0, 10);
          app.render();
          gizmo.update();

          const pixels = await renderFrame(app);
          const rgb = (x: number, y: number) => [...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 3)];

          expect(rgb(193, 128), 'x arrow head').toEqual([255, 0, 0]);
          expect(rgb(128, 62), 'y arrow head').toEqual([0, 255, 0]);
          expect(rgb(154, 101)[2], 'xy square, half over black').toBeCloseTo(128, -0.5);
        } finally {
          gizmo.destroy();
          view3d.destroy({ children: true });
          app.destroy(true);
        }
      });
    }
  });

  describe('a press on a handle through the real event boundary', () => {
    function makeScene() {
      const view3d = makeView();
      const behind = new Mesh3D({
        geometry: new CubeGeometry({ width: 10, height: 10, depth: 1 }),
        material: new Material3D(),
        position: { x: 0, y: 0, z: -2 },
        eventMode: 'static',
        parent: view3d.root,
      });
      const target = new Container3D({ parent: view3d.root });
      const gizmo = new TransformGizmo({ view: view3d, target, size: ARROW, autoUpdate: false });
      const orbit = new OrbitCamera({ view: view3d, autoUpdate: false });
      const root = new Container();

      created.push(gizmo);
      root.addChild(view3d);
      updateCameraProjectionForView(view3d, view3d.camera, new Rectangle(0, 0, SIZE.width, SIZE.height), {
        x: 0,
        y: 0,
      });
      updateView3DTransforms(view3d);

      const heard: string[] = [];

      behind.on('pointerdown', () => heard.push('mesh pointerdown'));
      behind.on('pointertap', () => heard.push('mesh pointertap'));
      view3d.on('pointerdown', () => heard.push('view pointerdown'));
      view3d.on('pointertap', () => heard.push('view pointertap'));
      orbit.on('start', () => heard.push('orbit start'));

      const boundary = new EventBoundary(root);
      const send = (type: string, x: number, y: number): void => {
        const event = new PixiPointerEvent(boundary);

        event.type = type;
        event.pointerId = 1;
        event.button = 0;
        event.pointerType = 'mouse';
        event.nativeEvent = { type } as PointerEvent;
        event.global.set(x, y);
        boundary.mapEvent(event);
      };

      return { gizmo, orbit, target, heard, send };
    }

    it('reaches neither the mesh behind it, the view nor an OrbitCamera, nor do its release and tap', () => {
      const { gizmo, orbit, target, heard, send } = makeScene();

      send('pointerdown', 460, 300);
      send('pointerup', 460, 300);

      expect(heard).toEqual([]);
      expect(gizmo.dragging).toBe(false);
      expect(target.position.x).toBe(0);
      orbit.destroy();
    });

    it('lets a press away from the handles through to the scene and the camera', () => {
      const { orbit, heard, send } = makeScene();

      send('pointerdown', 250, 450);
      send('pointerup', 250, 450);

      expect(heard).toEqual([
        'mesh pointerdown',
        'orbit start',
        'view pointerdown',
        'mesh pointertap',
        'view pointertap',
      ]);
      orbit.destroy();
    });
  });

  it('destroys its geometries and materials and leaves the scene', () => {
    const { gizmo } = make({ mode: 'rotate' });
    const geometries = new Set<Geometry3D>();
    const materials = new Set<BaseMaterial3D>();

    for (const mode of ['translate', 'rotate', 'scale'] as const) {
      gizmo.mode = mode;
      gizmo.update();
    }
    gizmo.root.traverse((node) => {
      if (node instanceof Mesh3D) {
        geometries.add(node.geometry);
        materials.add(node.material);
      }
    });
    const destroys = [...geometries].map((geometry) => vi.spyOn(geometry, 'destroy'));
    const view = gizmo.view;

    gizmo.destroy();
    created.length = 0;

    expect(view.root.children).not.toContain(gizmo.root);
    for (const spy of destroys) expect(spy).toHaveBeenCalled();
    for (const material of materials) expect(material.destroyed).toBe(true);
  });
});
