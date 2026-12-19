import * as core from '@pixi/3d';
import { Application } from 'pixi.js';

const app = new Application();

await app.init({ resizeTo: window });
console.log(app, core);
