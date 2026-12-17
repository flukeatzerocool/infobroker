// @implements REQ-108 REQ-060a
// In-memory candidate prefilter for lexical knowledge-base search. Built from
// already-stored embeddings and never persisted, so it works identically for
// plaintext and encrypted stores and requires no data migration. A fixed-size
// Bloom signature over the nonzero embedding buckets is a sound filter for the
// signed-hash model: a nonzero cosine dot product requires a shared nonzero
// bucket, so a signature miss can never hide a true match. Bloom false
// positives only cost an extra scan. The signature store is capped by both
// bytes and entry count; above either cap the filter disables itself and
// callers fall back to a full scan.

import type { PrefilterPageItem } from "./kb-store.js";

export const PREFILTER_BITS = 2048;
export const PREFILTER_BYTES = PREFILTER_BITS / 8;
export const PREFILTER_HASHES = 3;
export const DEFAULT_PREFILTER_MAX_BYTES = 32 * 1024 * 1024;
export const DEFAULT_PREFILTER_MAX_ENTRIES = 131072;
export const PREFILTER_WARMUP_BATCH_SIZE = 32;
export const PREFILTER_WARMUP_DEBOUNCE_MS = 50;

function mix1(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b);
  h ^= h >>> 16;
  return h >>> 0;
}

function mix2(value: number): number {
  let h = Math.imul(value >>> 0, 0x27d4eb2d);
  h ^= h >>> 15;
  return h >>> 0;
}

function setBit(signature: Uint8Array, bucket: number): void {
  const h1 = mix1(bucket);
  const h2 = (mix2(bucket) | 1) >>> 0;
  for (let i = 0; i < PREFILTER_HASHES; i++) {
    const bit = ((h1 + Math.imul(i, h2)) >>> 0) % PREFILTER_BITS;
    signature[bit >>> 3]! |= 1 << (bit & 7);
  }
}

function hasBitAt(
  signatures: Uint8Array,
  slotOffset: number,
  bucket: number
): boolean {
  const h1 = mix1(bucket);
  const h2 = (mix2(bucket) | 1) >>> 0;
  for (let i = 0; i < PREFILTER_HASHES; i++) {
    const bit = ((h1 + Math.imul(i, h2)) >>> 0) % PREFILTER_BITS;
    if ((signatures[slotOffset + (bit >>> 3)]! & (1 << (bit & 7))) === 0) {
      return false;
    }
  }
  return true;
}

function bucketSignatures(embedding: readonly number[]): Uint8Array | null {
  if (embedding.length === 0) return null;
  const signature = new Uint8Array(PREFILTER_BYTES);
  let nonZero = 0;
  for (let i = 0; i < embedding.length; i++) {
    if (embedding[i] !== 0) {
      setBit(signature, i);
      nonZero++;
    }
  }
  return nonZero === 0 ? null : signature;
}

export interface PrefilterChunk {
  id: string;
  embedding: readonly number[];
}

export interface BuildPrefilterInPagesOptions {
  fetchPage(
    cursor: number | null,
    limit: number
  ): { items: readonly PrefilterPageItem[]; nextRowid: number | null };
  batchSize?: number;
  isStale?: () => boolean;
  yieldControl?: () => Promise<void>;
}

/**
 * Build a prefilter page by page, yielding between batches. Returns null as
 * soon as `isStale` reports that the build no longer matches current state.
 */
export async function buildPrefilterInPages(
  options: BuildPrefilterInPagesOptions
): Promise<KbPrefilter | null> {
  const {
    fetchPage,
    batchSize = PREFILTER_WARMUP_BATCH_SIZE,
    isStale = () => false,
    yieldControl = () => new Promise<void>((resolve) => setImmediate(resolve)),
  } = options;
  const prefilter = new KbPrefilter();
  let cursor: number | null = null;
  while (true) {
    if (isStale()) return null;
    const page = fetchPage(cursor, batchSize);
    if (isStale()) return null;
    for (const item of page.items) {
      prefilter.addSparse(item);
      if (prefilter.isDisabled) return prefilter;
    }
    if (isStale()) return null;
    if (page.nextRowid === null) return prefilter;
    cursor = page.nextRowid;
    await yieldControl();
  }
}

export class KbPrefilter {
  /** Flat fixed-slot store: slot i occupies bytes [i*PREFILTER_BYTES, ...). */
  private signatures = new Uint8Array(0);
  private capacity = 0;
  private ids: string[] = [];
  private indexById = new Map<string, number>();
  private dims: number | null = null;
  private usedBytes = 0;
  private disabled = false;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly maxSlots: number;

  constructor(
    maxBytes: number = DEFAULT_PREFILTER_MAX_BYTES,
    maxEntries: number = DEFAULT_PREFILTER_MAX_ENTRIES
  ) {
    this.maxBytes = Math.max(0, Math.floor(maxBytes));
    this.maxEntries = Math.max(0, Math.floor(maxEntries));
    this.maxSlots = Math.min(
      Math.floor(this.maxBytes / PREFILTER_BYTES),
      this.maxEntries
    );
  }

  get size(): number {
    return this.ids.length;
  }

  get isDisabled(): boolean {
    return this.disabled;
  }

  /** Allocated signature buffer bytes (never exceeds the byte cap). */
  get allocatedBytes(): number {
    return this.capacity * PREFILTER_BYTES;
  }

  /** Add or replace one chunk's signature. Disables the filter on overflow. */
  add(chunk: PrefilterChunk): void {
    if (this.disabled) return;
    if (!Array.isArray(chunk.embedding) || chunk.embedding.length === 0) {
      this.disable();
      return;
    }
    if (this.dims === null) this.dims = chunk.embedding.length;
    else if (this.dims !== chunk.embedding.length) {
      this.disable();
      return;
    }
    const signature = bucketSignatures(chunk.embedding);
    if (!signature) {
      this.disable();
      return;
    }
    this.storeSignature(chunk.id, signature);
  }

  /**
   * Add or replace one sparse chunk signature for background warm-up without
   * materializing a dense embedding array. Malformed dims/indices disable the
   * filter just like add().
   */
  addSparse(item: PrefilterPageItem): void {
    if (this.disabled) return;
    if (
      !Number.isInteger(item.dims) ||
      item.dims <= 0 ||
      !(item.indices instanceof Uint16Array) ||
      item.indices.length === 0
    ) {
      this.disable();
      return;
    }
    const signature = new Uint8Array(PREFILTER_BYTES);
    let previous = -1;
    for (let i = 0; i < item.indices.length; i++) {
      const index = item.indices[i]!;
      if (index >= item.dims || index <= previous) {
        this.disable();
        return;
      }
      setBit(signature, index);
      previous = index;
    }
    if (this.dims === null) this.dims = item.dims;
    else if (this.dims !== item.dims) {
      this.disable();
      return;
    }
    this.storeSignature(item.id, signature);
  }

  private storeSignature(id: string, signature: Uint8Array): void {
    const existing = this.indexById.get(id);
    if (existing === undefined) {
      if (
        this.ids.length >= this.maxEntries ||
        this.usedBytes + PREFILTER_BYTES > this.maxBytes ||
        this.ids.length >= this.maxSlots
      ) {
        this.disable();
        return;
      }
      this.ensureCapacity(this.ids.length + 1);
      if (this.disabled) return;
      const slot = this.ids.length;
      this.ids.push(id);
      this.indexById.set(id, slot);
      this.signatures.set(signature, slot * PREFILTER_BYTES);
      this.usedBytes += PREFILTER_BYTES;
      return;
    }
    this.signatures.set(signature, existing * PREFILTER_BYTES);
  }

  /**
   * Candidate ids whose signatures contain at least one query bucket. Returns null
   * when filtering cannot help (disabled, empty, model mismatch, or nearly
   * everything is a candidate), signalling a full scan to the caller.
   */
  candidates(queryEmbedding: readonly number[]): Set<string> | null {
    if (this.disabled || this.ids.length === 0) return null;
    if (this.dims !== null && queryEmbedding.length !== this.dims) return null;
    const queryBuckets: number[] = [];
    for (let i = 0; i < queryEmbedding.length; i++) {
      if (queryEmbedding[i] !== 0) queryBuckets.push(i);
    }
    if (queryBuckets.length === 0) return null;

    const candidates = new Set<string>();
    for (let slot = 0; slot < this.ids.length; slot++) {
      const offset = slot * PREFILTER_BYTES;
      // A nonzero cosine dot requires a shared nonzero bucket; sharing any
      // one query bucket is enough to keep the chunk. Requiring all of them
      // would drop true matches.
      let hit = false;
      for (const bucket of queryBuckets) {
        if (hasBitAt(this.signatures, offset, bucket)) {
          hit = true;
          break;
        }
      }
      if (hit) candidates.add(this.ids[slot]!);
    }
    if (candidates.size >= this.ids.length) return null;
    return candidates;
  }

  clear(): void {
    this.signatures.fill(0, 0, this.ids.length * PREFILTER_BYTES);
    this.ids = [];
    this.indexById.clear();
    this.dims = null;
    this.usedBytes = 0;
    this.disabled = false;
  }

  private ensureCapacity(neededSlots: number): void {
    if (neededSlots <= this.capacity) return;
    const nextCapacity = Math.min(
      this.maxSlots,
      Math.max(neededSlots, this.capacity === 0 ? 1 : this.capacity * 2)
    );
    if (nextCapacity < neededSlots) {
      this.disable();
      return;
    }
    const next = new Uint8Array(nextCapacity * PREFILTER_BYTES);
    next.set(this.signatures.subarray(0, this.ids.length * PREFILTER_BYTES));
    this.signatures = next;
    this.capacity = nextCapacity;
  }

  private disable(): void {
    this.disabled = true;
    this.signatures = new Uint8Array(0);
    this.capacity = 0;
    this.ids = [];
    this.indexById.clear();
    this.usedBytes = 0;
  }
}
