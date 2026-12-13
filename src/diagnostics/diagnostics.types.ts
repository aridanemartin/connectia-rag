import type { Clock, DiagnosticsRecorder } from "../shared/shared.types.js";

export interface DiagnosticRecordInput {
  requestId: string;
  question: string;
  /** The rewritten question that was searched; null if not rewritten. */
  searchedQuestion?: string | null;
  answer: string | null;
  retrievedChunkIds: string[];
}

export interface DiagnosticsServiceOptions {
  repository: DiagnosticsStore;
  enabled: boolean;
  ttlHours: number;
  clock: Clock;
}

export interface DiagnosticsCliIO {
  write(line: string): void;
  error(line: string): void;
}

// ── diagnostics.repository.ts ───────────────────────────────────────

export interface DiagnosticInput {
  id: string;
  requestId: string;
  question: string;
  searchedQuestion?: string | null;
  answer: string | null;
  retrievedChunkIds: string[];
  expiresAt: string | Date;
}

export interface DiagnosticEntry {
  id: string;
  requestId: string;
  question: string;
  searchedQuestion: string | null;
  answer: string | null;
  retrievedChunkIds: string[];
  expiresAt: string;
  createdAt: string;
}

export interface DiagnosticRow {
  id: string;
  request_id: string;
  question: string;
  searched_question: string | null;
  answer: string | null;
  retrieved_chunk_ids: string;
  expires_at: string;
  created_at: string;
}

/** Stores diagnostic entries; implemented by DiagnosticsRepository. */
export interface DiagnosticsStore {
  insert(input: DiagnosticInput): DiagnosticEntry;
  find(id: string): DiagnosticEntry | undefined;
  listRecent(limit: number): DiagnosticEntry[];
  count(): number;
  purgeExpired(): number;
}

/** Records and purges diagnostics; implemented by DiagnosticsService. */
export interface Diagnostics extends DiagnosticsRecorder {
  purgeExpired(): Promise<number>;
  listRecent(limit: number): Promise<DiagnosticEntry[]>;
}
