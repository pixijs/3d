import type { GltfFormat } from '../GltfFormat';
import { NORMALIZED_SCALE } from './accessorToVertexFormat';

type Component = 5120 | 5121 | 5122 | 5123 | 5125 | 5126;

type ComponentArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Uint32Array | Float32Array;

interface ComponentArrayConstructor {
  new (length: number): ComponentArray;
  new (buffer: ArrayBufferLike, byteOffset?: number, length?: number): ComponentArray;
}

const TypedMap: Record<Component, ComponentArrayConstructor> = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};

const BYTES_PER: Record<Component, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};

const NUM_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
} as const;

/**
 * Returns tightly packed data as a view of the file's buffer unless `copy` is set; interleaved and
 * sparse data always come back as new arrays
 * @internal
 */
export function getBuffer(
  gltfRaw: GltfFormat,
  buffers: ArrayBuffer[],
  accessorIndex: number,
  copy = false,
): ArrayBufferView {
  const accessor = gltfRaw.accessors![accessorIndex];

  if (accessor.sparse) {
    return readSparseAccessor(gltfRaw, buffers, accessorIndex);
  }

  const bufferView = gltfRaw.bufferViews![accessor.bufferView!];
  const arrayBuffer: ArrayBuffer = buffers[bufferView.buffer];

  const componentType = accessor.componentType as Component;
  const TypeClass = TypedMap[componentType];
  const numComponents = NUM_COMPONENTS[accessor.type as keyof typeof NUM_COMPONENTS];

  const baseOffsetBytes = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const bytesPerComponent = BYTES_PER[componentType];
  const elementSizeBytes = numComponents * bytesPerComponent;
  const strideBytes = bufferView.byteStride ?? elementSizeBytes;
  const count = accessor.count;

  if (strideBytes === elementSizeBytes) {
    const view = new TypeClass(arrayBuffer, baseOffsetBytes, count * numComponents);
    return copy ? view.slice() : view;
  }

  const srcTyped = new TypeClass(arrayBuffer);
  const srcBase = baseOffsetBytes / bytesPerComponent;
  const strideElements = strideBytes / bytesPerComponent;
  const out = new TypeClass(count * numComponents);

  let dst = 0;
  for (let i = 0; i < count; i++) {
    const srcRow = srcBase + i * strideElements;
    for (let c = 0; c < numComponents; c++) {
      out[dst++] = srcTyped[srcRow + c];
    }
  }

  return out;
}

/** VEC3, the usual sparse morph target, gets its own unrolled loop for speed */
function readSparseAccessor(gltfRaw: GltfFormat, buffers: ArrayBuffer[], accessorIndex: number): ArrayBufferView {
  const accessor = gltfRaw.accessors![accessorIndex];
  const sparse = accessor.sparse!;
  const componentType = accessor.componentType as Component;
  const TypeClass = TypedMap[componentType];
  const numComponents = NUM_COMPONENTS[accessor.type as keyof typeof NUM_COMPONENTS];
  const total = accessor.count * numComponents;

  const out = new TypeClass(total);
  if (accessor.bufferView !== undefined) {
    const bufferView = gltfRaw.bufferViews![accessor.bufferView];
    const baseOffset = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    out.set(new TypeClass(buffers[bufferView.buffer], baseOffset, total));
  }

  const indicesView = gltfRaw.bufferViews![sparse.indices.bufferView];
  const IndexClass = TypedMap[sparse.indices.componentType as Component];
  const indices = new IndexClass(
    buffers[indicesView.buffer],
    (indicesView.byteOffset ?? 0) + (sparse.indices.byteOffset ?? 0),
    sparse.count,
  );
  const valuesView = gltfRaw.bufferViews![sparse.values.bufferView];
  const values = new TypeClass(
    buffers[valuesView.buffer],
    (valuesView.byteOffset ?? 0) + (sparse.values.byteOffset ?? 0),
    sparse.count * numComponents,
  );

  if (numComponents === 3) {
    for (let i = 0; i < sparse.count; i++) {
      const d = indices[i] * 3;
      const s = i * 3;
      out[d] = values[s];
      out[d + 1] = values[s + 1];
      out[d + 2] = values[s + 2];
    }
  } else {
    for (let i = 0; i < sparse.count; i++) {
      const dstBase = indices[i] * numComponents;
      const srcBase = i * numComponents;
      for (let c = 0; c < numComponents; c++) out[dstBase + c] = values[srcBase + c];
    }
  }

  return out;
}

/**
 * Signed normalized values clamp at -1, as glTF's decode formula does. Float data comes back as
 * `getBuffer` returns it, so it's a view of the file's buffer unless `copy` is set
 * @internal
 */
export function getBufferAsFloat32(
  gltfRaw: GltfFormat,
  buffers: ArrayBuffer[],
  accessorIndex: number,
  copy = false,
): Float32Array {
  const accessor = gltfRaw.accessors![accessorIndex];
  if (accessor.componentType === 5126) return getBuffer(gltfRaw, buffers, accessorIndex, copy) as Float32Array;

  const typedRaw = getBuffer(gltfRaw, buffers, accessorIndex) as Int16Array | Uint16Array | Int8Array | Uint8Array;
  const out = new Float32Array(typedRaw.length);

  if (accessor.normalized === true) {
    const scale = NORMALIZED_SCALE[accessor.componentType] ?? 1;
    const isSigned = accessor.componentType === 5120 || accessor.componentType === 5122;

    if (isSigned) {
      for (let i = 0; i < typedRaw.length; i++) {
        const v = typedRaw[i] * scale;
        out[i] = v < -1 ? -1 : v;
      }
    } else {
      for (let i = 0; i < typedRaw.length; i++) {
        out[i] = typedRaw[i] * scale;
      }
    }
  } else {
    out.set(typedRaw);
  }
  return out;
}
