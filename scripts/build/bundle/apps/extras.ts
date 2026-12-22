import * as core from '@pixi/3d';
import * as extras from '@pixi/3d/extras';
import { Application } from 'pixi.js';

const app = new Application();

await app.init({ resizeTo: window });
console.log(app, core, extras);
