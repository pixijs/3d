import { BufferUsage, BufferResource } from 'pixi.js';

import { Buffer3D } from '../../../core/buffers/Buffer3D';

/** @internal */
export const EMPTY_BUFFER_RESOURCE = new BufferResource({
  buffer: new Buffer3D({
    data: new Int32Array(1),
    usage: BufferUsage.STORAGE | BufferUsage.COPY_DST | BufferUsage.COPY_SRC,
    label: 'EmptyBufferResource',
    shrinkToFit: false,
  }),
});
