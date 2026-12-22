import { CubeGeometry, DirectionalLight, Material3D, Mesh3D, View3D } from '@pixi/3d';
import { Application } from 'pixi.js';

const app = new Application();

await app.init({ resizeTo: window });
document.body.appendChild(app.canvas);

const view3d = new View3D({ autoResize: true });
const cube = new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D({ baseColor: 0xdd4444 }) });
const sun = new DirectionalLight({ intensity: 3 });

app.stage.addChild(view3d);
view3d.root.addChild(cube, sun);
view3d.camera.position.set(0, 1.5, 4);
