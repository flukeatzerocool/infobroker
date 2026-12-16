// @implements REQ-064 REQ-072
// Pure source-document summary rules shared by the SQLite source index, the
// rebuild path, and deduplication. No persistence or connection state lives
// here; the store owns tables, keyed columns, and mutations.
import type { KbChunk } from "./types.js";
import { originIdentity } from "./origin-identity.js";

export const SOURCE_SUMMARY_VERSION = 2;

export interface KbChunkRow {
  chunk: KbChunk;
  rowid: number;
}

export interface SourceDocumentSummary {
  version: number;
  source_url: string;
  collection: string;
  source_type: string;
  origin_identity: string | null;
  title: string;
  chunk_text_prefix: string;
  body_prefix: string;
  source_updated_at?: string;
  first_ingested_at: number;
  first_chunk_order: number;
  chunk_count: number;
  last_ingested_at: number;
  freshness_tier: string;
}

/** A stored chunk is `${title}: ${body}`; the body is what identity is read from. */
export function chunkBody(title: string, text: string): string {
  const prefix = title ? `${title}: ` : "";
  return prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

export function chunkTextPrefix(text: string): string {
  return text.slice(0, 500);
}

export function chunkBodyPrefix(title: string, text: string): string {
  return chunkBody(title, text).slice(0, 500);
}

function ordered(rows: ReadonlyArray<KbChunkRow>): KbChunkRow[] {
  return [...rows].sort((a, b) => {
    const at = a.chunk.ingested_at - b.chunk.ingested_at;
    return at !== 0 ? at : a.rowid - b.rowid;
  });
}

function summaryForRow(row: KbChunkRow, sourceUpdatedAt?: string): SourceDocumentSummary {
  const { chunk } = row;
  return {
    version: SOURCE_SUMMARY_VERSION,
    source_url: chunk.source_url,
    collection: chunk.collection,
    source_type: chunk.source_type,
    origin_identity: originIdentity(chunk.source_url),
    title: chunk.title,
    chunk_text_prefix: chunkTextPrefix(chunk.text),
    body_prefix: chunkBodyPrefix(chunk.title, chunk.text),
    ...(sourceUpdatedAt ? { source_updated_at: sourceUpdatedAt } : {}),
    first_ingested_at: chunk.ingested_at,
    first_chunk_order: row.rowid,
    chunk_count: 1,
    last_ingested_at: chunk.ingested_at,
    freshness_tier: chunk.freshness_tier ?? "",
  };
}

function sameScope(
  left: { source_url: string; collection: string; source_type: string },
  right: { source_url: string; collection: string; source_type: string }
): boolean {
  return (
    left.source_url === right.source_url &&
    left.collection === right.collection &&
    left.source_type === right.source_type
  );
}

export function deriveSourceSummary(rows: ReadonlyArray<KbChunkRow>): SourceDocumentSummary | null {
  if (rows.length === 0) return null;
  const sorted = ordered(rows);
  if (sorted.every((row) => row.chunk.source_url === "")) return null;
  const first = sorted[0]!;
  if (sorted.some((row) => row.chunk.source_url === "")) {
    throw new Error("source summary cannot mix empty and non-empty source URLs");
  }
  for (const row of sorted) {
    if (!sameScope(first.chunk, row.chunk)) {
      throw new Error("source summary rows span more than one scope");
    }
  }
  const sourceUpdatedAt = sorted.find((row) => row.chunk.source_updated_at)?.chunk.source_updated_at;
  const summary = summaryForRow(first, sourceUpdatedAt);
  return {
    ...summary,
    chunk_count: sorted.length,
    last_ingested_at: sorted.reduce((max, row) => Math.max(max, row.chunk.ingested_at), 0),
  };
}

export function applyChunkToSummary(
  existing: SourceDocumentSummary | null,
  row: KbChunkRow
): SourceDocumentSummary | null {
  if (row.chunk.source_url === "") return null;
  if (existing !== null && !sameScope(existing, row.chunk)) {
    throw new Error("source summary scope changed while applying a chunk");
  }
  if (existing === null) {
    const sourceUpdatedAt = row.chunk.source_updated_at || undefined;
    return summaryForRow(row, sourceUpdatedAt);
  }
  const next: SourceDocumentSummary = {
    ...existing,
    version: SOURCE_SUMMARY_VERSION,
    chunk_count: existing.chunk_count + 1,
    last_ingested_at: Math.max(existing.last_ingested_at, row.chunk.ingested_at),
  };
  if (!existing.source_updated_at && row.chunk.source_updated_at) {
    return { ...next, source_updated_at: row.chunk.source_updated_at };
  }
  return next;
}
