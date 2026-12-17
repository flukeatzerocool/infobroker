// @implements REQ-108 REQ-060a prefilter-soundness
import { describe, it, expect } from "vitest";
import {
  DEFAULT_PREFILTER_MAX_BYTES,
  DEFAULT_PREFILTER_MAX_ENTRIES,
  KbPrefilter,
  PREFILTER_BYTES,
  PREFILTER_WARMUP_BATCH_SIZE,
  buildPrefilterInPages,
} from "./kb-prefilter.js";

const DIMS = 4096;

function embedding(indices: number[], dims = DIMS): number[] {
  const vec = new Array<number>(dims).fill(0);
  for (const index of indices) vec[index] = 1;
  return vec;
}

function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) sum += a[i]! * b[i]!;
  return sum;
}

describe("KB lexical prefilter (REQ-108, REQ-060a)", () => {
  it("never drops a chunk with a nonzero dot product (soundness)", () => {
    const prefilter = new KbPrefilter();
    const chunks: Array<{ id: string; vec: number[] }> = [];
    for (let i = 0; i < 300; i++) {
      // Deterministic sparse vectors: broadly spread bucket indices.
      const indices: number[] = [];
      for (let j = 0; j < 12; j++) indices.push((i * 37 + j * 211) % DIMS);
      const vec = embedding(indices);
      chunks.push({ id: `chunk-${i}`, vec });
      prefilter.add({ id: `chunk-${i}`, embedding: vec });
    }

    for (let q = 0; q < 25; q++) {
      const query = embedding([(q * 53) % DIMS, (q * 97 + 3) % DIMS, (q * 17 + 11) % DIMS]);
      const candidates = prefilter.candidates(query);
      if (candidates === null) continue;
      for (const chunk of chunks) {
        if (dot(query, chunk.vec) !== 0) expect(candidates.has(chunk.id)).toBe(true);
      }
    }
  });

  it("prunes non-overlapping chunks", () => {
    const prefilter = new KbPrefilter();
    prefilter.add({ id: "match", embedding: embedding([1, 2, 3]) });
    prefilter.add({ id: "disjoint", embedding: embedding([1000, 1001, 1002]) });
    const candidates = prefilter.candidates(embedding([1]));
    expect(candidates?.has("match")).toBe(true);
    expect(candidates?.has("disjoint")).toBe(false);
    expect(candidates?.size).toBe(1);
  });

  it("disables itself above the memory cap and signals a full scan", () => {
    const prefilter = new KbPrefilter(2 * PREFILTER_BYTES);
    prefilter.add({ id: "a", embedding: embedding([1]) });
    prefilter.add({ id: "b", embedding: embedding([2]) });
    expect(prefilter.isDisabled).toBe(false);
    prefilter.add({ id: "c", embedding: embedding([3]) });
    expect(prefilter.isDisabled).toBe(true);
    expect(prefilter.size).toBe(0);
    expect(prefilter.candidates(embedding([1]))).toBeNull();
  });

  it("falls back when the query and stored vectors use different dimensions", () => {
    const prefilter = new KbPrefilter();
    prefilter.add({ id: "a", embedding: embedding([1], 8) });
    expect(prefilter.candidates(embedding([1], 16))).toBeNull();
  });

  it("falls back when any stored embedding is empty or malformed", () => {
    const empty = new KbPrefilter();
    empty.add({ id: "a", embedding: [] });
    expect(empty.isDisabled).toBe(true);
    expect(empty.candidates(embedding([1]))).toBeNull();

    const zero = new KbPrefilter();
    zero.add({ id: "a", embedding: new Array<number>(8).fill(0) });
    expect(zero.isDisabled).toBe(true);
    expect(zero.candidates(embedding([1]))).toBeNull();

    const mismatch = new KbPrefilter();
    mismatch.add({ id: "a", embedding: embedding([1], 8) });
    mismatch.add({ id: "b", embedding: embedding([2], 16) });
    expect(mismatch.isDisabled).toBe(true);
  });

  it("keeps default headroom at 65,537 and 131,072 entries and disables on the 131,073rd", () => {
    expect(DEFAULT_PREFILTER_MAX_BYTES).toBe(32 * 1024 * 1024);
    expect(DEFAULT_PREFILTER_MAX_ENTRIES).toBe(131072);
    expect(PREFILTER_WARMUP_BATCH_SIZE).toBe(32);
    const vector = embedding([1], 64);
    const prefilter = new KbPrefilter();
    for (let i = 0; i < 65_537; i++) {
      prefilter.add({ id: `c-${i}`, embedding: vector });
      if (prefilter.isDisabled) break;
    }
    expect(prefilter.isDisabled).toBe(false);
    expect(prefilter.size).toBe(65_537);
    for (let i = 65_537; i < 131_072; i++) {
      prefilter.add({ id: `c-${i}`, embedding: vector });
      if (prefilter.isDisabled) break;
    }
    expect(prefilter.isDisabled).toBe(false);
    expect(prefilter.size).toBe(131_072);
    expect(prefilter.allocatedBytes).toBe(DEFAULT_PREFILTER_MAX_BYTES);
    prefilter.add({ id: "overflow", embedding: vector });
    expect(prefilter.isDisabled).toBe(true);
    expect(prefilter.size).toBe(0);
    expect(prefilter.allocatedBytes).toBe(0);
    expect(prefilter.candidates(vector)).toBeNull();
  });

  it("bounds memory by byte and entry caps, overwrites in place, and clears retaining capacity", () => {
    const prefilter = new KbPrefilter(2 * PREFILTER_BYTES, 8);
    prefilter.add({ id: "a", embedding: embedding([1]) });
    prefilter.add({ id: "b", embedding: embedding([2]) });
    expect(prefilter.allocatedBytes).toBeLessThanOrEqual(2 * PREFILTER_BYTES);
    // Overwriting an existing id replaces its signature without consuming a slot.
    prefilter.add({ id: "a", embedding: embedding([3]) });
    expect(prefilter.size).toBe(2);
    expect(prefilter.isDisabled).toBe(false);
    expect(prefilter.candidates(embedding([3]))?.has("a")).toBe(true);
    expect(prefilter.candidates(embedding([1]))?.size ?? 0).toBe(0);
    prefilter.add({ id: "c", embedding: embedding([4]) });
    expect(prefilter.isDisabled).toBe(true);
    expect(prefilter.size).toBe(0);
    expect(prefilter.allocatedBytes).toBe(0);

    const clearable = new KbPrefilter(PREFILTER_BYTES * 8, 3);
    clearable.add({ id: "a", embedding: embedding([1]) });
    clearable.add({ id: "b", embedding: embedding([2]) });
    clearable.add({ id: "c", embedding: embedding([3]) });
    expect(clearable.isDisabled).toBe(false);
    clearable.clear();
    expect(clearable.size).toBe(0);
    expect(clearable.candidates(embedding([1]))).toBeNull();
    clearable.add({ id: "a", embedding: embedding([1], 8) });
    clearable.add({ id: "b", embedding: embedding([5], 8) });
    expect(clearable.isDisabled).toBe(false);
    expect(clearable.size).toBe(2);
    expect(clearable.candidates(embedding([1], 8))?.has("a")).toBe(true);
  });

  it("builds from multiple sparse pages, yielding exactly between pages", async () => {
    const chunks = Array.from({ length: 30 }, (_, i) => ({
      id: `paged-${i}`,
      embedding: embedding([(i % 5) + 1, 100 + (i % 7)]),
    }));
    const sparseItems = chunks.map((chunk) => ({
      id: chunk.id,
      dims: DIMS,
      indices: Uint16Array.from(
        chunk.embedding.flatMap((value, index) => (value !== 0 ? [index] : []))
      ),
    }));
    const pages = [sparseItems.slice(0, 10), sparseItems.slice(10, 20), sparseItems.slice(20)];
    let fetches = 0;
    let yields = 0;
    const built = await buildPrefilterInPages({
      batchSize: 10,
      fetchPage: (cursor, limit) => {
        expect(limit).toBe(10);
        const expectedIndex = cursor === null ? 0 : cursor;
        expect(expectedIndex).toBe(fetches);
        fetches++;
        return {
          items: pages[expectedIndex]!,
          nextRowid: expectedIndex + 1 < pages.length ? expectedIndex + 1 : null,
        };
      },
      yieldControl: async () => {
        yields++;
      },
    });
    expect(built).not.toBeNull();
    expect(fetches).toBe(3);
    expect(yields).toBe(2);
    const direct = new KbPrefilter();
    for (const chunk of chunks) direct.add(chunk);
    expect(built!.size).toBe(direct.size);
    for (const query of [embedding([1]), embedding([3]), embedding([5, 104])]) {
      const expected = direct.candidates(query);
      const actual = built!.candidates(query);
      expect(actual === null ? null : [...actual].sort()).toEqual(expected === null ? null : [...expected].sort());
    }
  });

  it("validates sparse items and disables on malformed or mismatched dimensions", () => {
    const prefilter = new KbPrefilter();
    prefilter.addSparse({ id: "a", dims: 8, indices: Uint16Array.from([1, 4]) });
    prefilter.addSparse({ id: "b", dims: 8, indices: Uint16Array.from([2]) });
    expect(prefilter.isDisabled).toBe(false);
    expect(prefilter.candidates(embedding([1], 8))?.has("a")).toBe(true);
    prefilter.addSparse({ id: "a", dims: 8, indices: Uint16Array.from([2]) });
    expect(prefilter.size).toBe(2);

    const mismatch = new KbPrefilter();
    mismatch.addSparse({ id: "a", dims: 8, indices: Uint16Array.from([1]) });
    mismatch.addSparse({ id: "b", dims: 16, indices: Uint16Array.from([1]) });
    expect(mismatch.isDisabled).toBe(true);

    for (const bad of [
      { id: "x", dims: 0, indices: Uint16Array.from([0]) },
      { id: "x", dims: 8, indices: Uint16Array.from([]) },
      { id: "x", dims: 8, indices: Uint16Array.from([8]) },
      { id: "x", dims: 8, indices: Uint16Array.from([2, 2]) },
      { id: "x", dims: 8, indices: Uint16Array.from([3, 1]) },
    ]) {
      const prefilter = new KbPrefilter();
      prefilter.addSparse(bad);
      expect(prefilter.isDisabled).toBe(true);
      expect(prefilter.candidates(embedding([1], 8))).toBeNull();
    }
  });

  it("returns null with zero fetches when stale before the start", async () => {
    let fetches = 0;
    const built = await buildPrefilterInPages({
      isStale: () => true,
      fetchPage: () => {
        fetches++;
        return { items: [], nextRowid: null };
      },
      yieldControl: async () => {},
    });
    expect(built).toBeNull();
    expect(fetches).toBe(0);
  });

  it("returns null and stops fetching when it becomes stale during a yield", async () => {
    let fetches = 0;
    let yields = 0;
    let stale = false;
    const built = await buildPrefilterInPages({
      batchSize: 10,
      isStale: () => stale,
      fetchPage: () => {
        fetches++;
        return {
          items: [{ id: `c-${fetches}`, dims: DIMS, indices: Uint16Array.from([1]) }],
          nextRowid: fetches,
        };
      },
      yieldControl: async () => {
        yields++;
        stale = true;
      },
    });
    expect(built).toBeNull();
    expect(fetches).toBe(1);
    expect(yields).toBe(1);
  });
});
