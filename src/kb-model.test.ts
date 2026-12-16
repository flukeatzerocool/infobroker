// @implements REQ-082 REQ-103
import { describe, it, expect, afterAll } from "vitest";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { testTmpDir } from "./lib/test-tmp.js";
import { DatabaseSync } from "node:sqlite";
import { initKb, kbIngest, kbStats, flushKbWrites, kbDelete, kbGet } from "./kb.js";
import type { KbConfig } from "./types.js";

const base = testTmpDir("kb-model-");

function makeConfig(storagePath: string, model: string): KbConfig {
  return {
    storage_path: storagePath,
    embedding_model: model,
    chunk_size: 512,
    chunk_overlap: 64,
    auto_index: false,
    default_collection: "default",
    max_results: 50,
    maintenance_interval_minutes: 0,
    kb_first_relevance_threshold: 0.3,
    kb_first_confidence_threshold: 0.5,
    freshness: {
      tiers: { stable: { decay_hours: 720, expiry_hours: 0 } },
      auto_classify: false,
      default_tier: "stable",
    },
  };
}

function storedDims(storagePath: string): number[] {
  const db = new DatabaseSync(join(storagePath, "vector-store.sqlite"), { readOnly: true });
  try {
    const dims: number[] = [];
    for (const row of db.prepare("SELECT payload FROM chunks").iterate() as Iterable<{ payload: Uint8Array }>) {
      const chunk = JSON.parse(Buffer.from(row.payload).toString("utf-8")) as { embedding: number[] };
      dims.push(chunk.embedding.length);
    }
    return dims;
  } finally {
    db.close();
  }
}

const SUBJECTS = [
  "automobile engines and transmissions need scheduled maintenance",
  "glacier moraine sediment records centuries of retreat",
  "orchestral brass sections rehearse intonation and balance",
  "pottery kilns fire clay above twelve hundred degrees",
  "tidal turbines convert reversing currents into electricity",
  "municipal archives preserve deeds and tax registers",
  "quarries extract granite blocks for harbour walls",
  "lighthouse beacons sweep the shipping channel at night",
  "meadow grasses host pollinators through the summer",
  "paper lanterns lit the festival procession",
];

function seed(storagePath: string, model: string): void {
  initKb(makeConfig(storagePath, "signed-hash-tfidf"));
  // Distinct subjects: REQ-072 deduplication now collapses documents whose
  // meaning substantially matches, so a templated seed would store one
  // document and defeat the model-reconciliation assertion.
  SUBJECTS.forEach((subject, i) => {
    kbIngest(subject, `doc ${i}`, `https://example.com/${i}`, "test");
  });
  flushKbWrites();
  if (model === "lsa") {
    // A fitted basis is built by the startup/model-change reconciliation over
    // the full corpus; an incremental single-chunk ingest cannot fit 9 dims.
    initKb(makeConfig(storagePath, "lsa"));
    flushKbWrites();
  }
}

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("Embedding-model reconciliation (REQ-082, REQ-103)", () => {
  it("re-embeds an lsa store when the configured model changes to signed-hash", () => {
    const dir = join(base, "lsa-to-hash");
    seed(dir, "lsa");
    expect(new Set(storedDims(dir))).toEqual(new Set([9]));

    initKb(makeConfig(dir, "signed-hash-tfidf"));

    expect(new Set(storedDims(dir))).toEqual(new Set([4096]));
    expect(kbStats().model_name).toBe("signed-hash-tfidf");
    expect(kbStats().events.some((event) => event.includes("Embedding model reconciled"))).toBe(true);
  });

  it("re-fits a signed-hash store when the configured model changes to lsa", () => {
    const dir = join(base, "hash-to-lsa");
    seed(dir, "signed-hash-tfidf");
    expect(new Set(storedDims(dir))).toEqual(new Set([4096]));

    initKb(makeConfig(dir, "lsa"));

    const dims = new Set(storedDims(dir));
    expect(dims.size).toBe(1);
    expect(dims.has(4096)).toBe(false);
    expect(kbStats().model_name).toBe("lsa");
    expect(kbStats().events.some((event) => event.includes("Embedding model reconciled"))).toBe(true);
  });

  it("re-embeds a legacy store with no recorded model and a stale vector width", () => {
    const dir = join(base, "legacy-store");
    seed(dir, "signed-hash-tfidf");

    const db = new DatabaseSync(join(dir, "vector-store.sqlite"));
    try {
      const rows = db.prepare("SELECT id, payload FROM chunks").all() as Array<{ id: string; payload: Uint8Array }>;
      const update = db.prepare("UPDATE chunks SET payload = ? WHERE id = ?");
      for (const row of rows) {
        const chunk = JSON.parse(Buffer.from(row.payload).toString("utf-8")) as { embedding: number[] };
        chunk.embedding = new Array(4000).fill(0.1);
        update.run(Buffer.from(JSON.stringify(chunk), "utf-8"), row.id);
      }
      db.prepare("DELETE FROM meta WHERE key = 'model'").run();
    } finally {
      db.close();
    }

    initKb(makeConfig(dir, "signed-hash-tfidf"));

    expect(new Set(storedDims(dir))).toEqual(new Set([4096]));
    expect(kbStats().events.some((event) => event.includes("Embedding model reconciled"))).toBe(true);
  });
});

// @implements REQ-082
describe("Fitted-model ingest and delete behaviour", () => {
  it("fits an empty lsa store from the first multi-chunk document, then clears and refits", () => {
    const dir = join(base, "lsa-cold-start");
    initKb(makeConfig(dir, "lsa"));
    const longDoc =
      "A fitted embedding basis needs at least two text chunks so the cold-start fit has a corpus to factor. ".repeat(12);
    kbIngest(longDoc, "cold start", "https://example.com/cold-start", "test");
    flushKbWrites();
    expect(new Set(storedDims(dir)).size).toBe(1);
    expect([...new Set(storedDims(dir))][0]).toBeGreaterThan(0);

    expect(kbDelete(undefined, "https://example.com/cold-start")).toBeGreaterThan(0);
    initKb(makeConfig(dir, "lsa"));
    expect(kbGet("https://example.com/cold-start")).toBeNull();
    expect(new Set(storedDims(dir))).toEqual(new Set());
    // The next ingest into the emptied store refits from its own chunks.
    kbIngest(longDoc, "cold start again", "https://example.com/cold-start-2", "test");
    flushKbWrites();
    const dims = [...new Set(storedDims(dir))];
    expect(dims).toHaveLength(1);
    expect(dims[0]).toBeGreaterThan(0);
  });
});

// @implements REQ-103
describe("Embedding-model degradation (REQ-103)", () => {
  it("reports the unavailable reference and a remediation naming the fallback", () => {
    const dir = join(base, "unknown-model");
    initKb(makeConfig(dir, "not-a-real-model"));

    const stats = kbStats();
    expect(stats.model_available).toBe(false);
    expect(stats.model_name).toBe("not-a-real-model");

    const event = stats.events.find((entry) => entry.includes("not-a-real-model"));
    expect(event).toBeDefined();
    expect(event).toContain("retrieval degraded to \"signed-hash-tfidf\"");
    expect(event).toContain("Remediation:");
    expect(event).toContain("config.local.json");
    expect(event).toContain("then reload");
  });
});
