// @implements REQ-108 REQ-060a
import { describe, expect, it } from "vitest";
import {
  EMBEDDING_MAX_DIMS,
  decodeEmbedding,
  decodeEmbeddingSparse,
  encodeEmbedding,
} from "./embedding-codec.js";

function roundTripVector(seed: number, dims = 4096, count = 65): number[] {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  const vector = new Array<number>(dims).fill(0);
  for (let i = 0; i < count; i++) {
    const index = next() % dims;
    vector[index] = ((next() / 0xffffffff) * 2 - 1) * 3.5;
  }
  return vector;
}

function mutateByte(bytes: Buffer, index: number, value: number): Buffer {
  const copy = Buffer.from(bytes);
  copy[index] = value;
  return copy;
}

describe("binary embedding codec (REQ-108, REQ-060a)", () => {
  it("encodes the exact sparse header and 10-byte entries", () => {
    const bytes = encodeEmbedding([0, 1.5, 0, -2.25]);
    expect(bytes.byteLength).toBe(6 + 2 * 10);
    expect(bytes[0]).toBe(1);
    expect(bytes[1]).toBe(0);
    expect(bytes.readUInt16LE(2)).toBe(4);
    expect(bytes.readUInt16LE(4)).toBe(2);
    expect(bytes.readUInt16LE(6)).toBe(1);
    expect(bytes.readDoubleLE(8)).toBe(1.5);
    expect(bytes.readUInt16LE(16)).toBe(3);
    expect(bytes.readDoubleLE(18)).toBe(-2.25);
  });

  it("round-trips empty, dense-zero, and sampled sparse vectors bit-identically", () => {
    expect(encodeEmbedding([]).byteLength).toBe(6);
    expect(decodeEmbedding(encodeEmbedding([]))).toEqual([]);
    const zeros = new Array<number>(4096).fill(0);
    const zeroBytes = encodeEmbedding(zeros);
    expect(zeroBytes.byteLength).toBe(6);
    expect(decodeEmbedding(zeroBytes)).toEqual(zeros);

    for (let seed = 1; seed <= 8; seed++) {
      const vector = roundTripVector(seed);
      const bytes = encodeEmbedding(vector);
      const decoded = decodeEmbedding(bytes);
      const legacyJson = JSON.parse(JSON.stringify(vector)) as number[];
      expect(decoded).toEqual(legacyJson);
      for (let i = 0; i < vector.length; i++) {
        expect(Object.is(decoded[i], vector[i])).toBe(true);
      }
      const sparse = decodeEmbeddingSparse(bytes);
      expect(sparse.dims).toBe(4096);
      expect(sparse.indices.length).toBe(vector.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0));
      for (let i = 0; i < sparse.indices.length; i++) {
        expect(sparse.values[i]).toBe(vector[sparse.indices[i]!]);
      }
    }
  });

  it("rejects oversized and non-finite input", () => {
    expect(() => encodeEmbedding(new Array(EMBEDDING_MAX_DIMS + 1).fill(0))).toThrow();
    expect(() => encodeEmbedding([0, Number.NaN])).toThrow();
    expect(() => encodeEmbedding([Number.POSITIVE_INFINITY])).toThrow();
  });

  it("rejects malformed bytes: version, flags, length, dims, count, order, value, trailing", () => {
    const valid = encodeEmbedding([0, 1, 0, 2]);
    expect(() => decodeEmbedding(Buffer.alloc(0))).toThrow();
    expect(() => decodeEmbedding(valid.subarray(0, 5))).toThrow();
    expect(() => decodeEmbedding(mutateByte(valid, 0, 2))).toThrow();
    expect(() => decodeEmbedding(mutateByte(valid, 1, 1))).toThrow();
    expect(() => decodeEmbedding(Buffer.concat([valid, Buffer.from([0])]))).toThrow();
    const badLength = Buffer.from(valid);
    badLength.writeUInt16LE(3, 4);
    expect(() => decodeEmbedding(badLength)).toThrow();

    const dimsTooLarge = Buffer.from(valid);
    dimsTooLarge.writeUInt16LE(EMBEDDING_MAX_DIMS + 1, 2);
    expect(() => decodeEmbedding(dimsTooLarge)).toThrow();

    const countTooLarge = Buffer.from(valid);
    countTooLarge.writeUInt16LE(5, 4);
    expect(() => decodeEmbedding(countTooLarge)).toThrow();

    const outOfRangeIndex = Buffer.from(valid);
    outOfRangeIndex.writeUInt16LE(4, 16);
    expect(() => decodeEmbedding(outOfRangeIndex)).toThrow();

    const duplicateIndex = Buffer.from(valid);
    duplicateIndex.writeUInt16LE(1, 16);
    expect(() => decodeEmbedding(duplicateIndex)).toThrow();

    const outOfOrder = Buffer.from(valid);
    outOfOrder.writeUInt16LE(2, 6);
    outOfOrder.writeUInt16LE(1, 16);
    expect(() => decodeEmbedding(outOfOrder)).toThrow();

    const nonFinite = Buffer.from(valid);
    nonFinite.writeDoubleLE(Number.NaN, 8);
    expect(() => decodeEmbedding(nonFinite)).toThrow();
  });
});
