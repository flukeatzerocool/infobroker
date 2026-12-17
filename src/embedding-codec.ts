// @implements REQ-108 REQ-060a
// Compact binary sparse-vector codec for stored knowledge-base embeddings.
// Layout: 6-byte header [version:uint8=1][flags:uint8=0][dims:uint16LE]
// [count:uint16LE], then count 10-byte entries [index:uint16LE][value:float64LE]
// in strictly ascending index order. Dimensions 0..4096. Exact float64 values
// preserve search scores and rankings without lossy quantization or a readable
// decimal text vector at rest.

export const EMBEDDING_CODEC_VERSION = 1;
export const EMBEDDING_CODEC_FLAGS = 0;
export const EMBEDDING_MAX_DIMS = 4096;
const HEADER_BYTES = 6;
const ENTRY_BYTES = 10;

export interface SparseEmbedding {
  dims: number;
  indices: Uint16Array;
  values: Float64Array;
}

function validateDimsLength(dims: number): void {
  if (!Number.isInteger(dims) || dims < 0 || dims > EMBEDDING_MAX_DIMS) {
    throw new Error(
      `embedding dimensions ${String(dims)} out of range 0..${EMBEDDING_MAX_DIMS}`
    );
  }
}

function parseSparse(bytes: Uint8Array): SparseEmbedding {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error("embedding bytes must be a Uint8Array");
  }
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error("embedding bytes are shorter than the header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(0);
  if (version !== EMBEDDING_CODEC_VERSION) {
    throw new Error(`unsupported embedding codec version ${version}`);
  }
  const flags = view.getUint8(1);
  if (flags !== EMBEDDING_CODEC_FLAGS) {
    throw new Error(`unsupported embedding codec flags ${flags}`);
  }
  const dims = view.getUint16(2, true);
  if (dims > EMBEDDING_MAX_DIMS) {
    throw new Error(
      `embedding dimensions ${dims} exceed ${EMBEDDING_MAX_DIMS}`
    );
  }
  const count = view.getUint16(4, true);
  if (count > dims) {
    throw new Error(
      `embedding entry count ${count} exceeds dimensions ${dims}`
    );
  }
  const expectedLength = HEADER_BYTES + count * ENTRY_BYTES;
  if (bytes.byteLength !== expectedLength) {
    throw new Error(
      `embedding length mismatch: expected ${expectedLength}, got ${bytes.byteLength}`
    );
  }
  const indices = new Uint16Array(count);
  const values = new Float64Array(count);
  let previous = -1;
  for (let i = 0; i < count; i++) {
    const offset = HEADER_BYTES + i * ENTRY_BYTES;
    const index = view.getUint16(offset, true);
    if (index >= dims) {
      throw new Error(`embedding index ${index} out of range for ${dims} dims`);
    }
    if (index <= previous) {
      throw new Error(
        `embedding indices must be strictly ascending (${index} after ${previous})`
      );
    }
    const value = view.getFloat64(offset + 2, true);
    if (!Number.isFinite(value)) {
      throw new Error(`embedding value at index ${index} is not finite`);
    }
    indices[i] = index;
    values[i] = value;
    previous = index;
  }
  return { dims, indices, values };
}

/** Encode a dense vector into the compact sparse binary format. */
export function encodeEmbedding(values: readonly number[]): Buffer {
  const dims = values.length;
  validateDimsLength(dims);
  let count = 0;
  for (let i = 0; i < dims; i++) {
    const value = values[i]!;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`embedding value at index ${i} is not finite`);
    }
    if (value !== 0) count++;
  }
  if (count > dims) {
    throw new Error(`embedding entry count ${count} exceeds dimensions ${dims}`);
  }
  const buffer = Buffer.alloc(HEADER_BYTES + count * ENTRY_BYTES);
  buffer.writeUInt8(EMBEDDING_CODEC_VERSION, 0);
  buffer.writeUInt8(EMBEDDING_CODEC_FLAGS, 1);
  buffer.writeUInt16LE(dims, 2);
  buffer.writeUInt16LE(count, 4);
  let offset = HEADER_BYTES;
  for (let i = 0; i < dims; i++) {
    const value = values[i]!;
    if (value === 0) continue;
    buffer.writeUInt16LE(i, offset);
    buffer.writeDoubleLE(value, offset + 2);
    offset += ENTRY_BYTES;
  }
  return buffer;
}

/** Decode compact embedding bytes into a dense vector. */
export function decodeEmbedding(bytes: Uint8Array): number[] {
  const sparse = parseSparse(bytes);
  const out = new Array<number>(sparse.dims).fill(0);
  for (let i = 0; i < sparse.indices.length; i++) {
    out[sparse.indices[i]!] = sparse.values[i]!;
  }
  return out;
}

/** Decode compact embedding bytes into sparse index/value arrays. */
export function decodeEmbeddingSparse(bytes: Uint8Array): SparseEmbedding {
  return parseSparse(bytes);
}
