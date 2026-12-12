import type { Audience } from "../../src/access/access.types.js";
import type { Chunk } from "../../src/documents/document.types.js";
import type {
  ChunkPayload,
  VectorPoint,
} from "../../src/infra/vector-store/vector-store.types.js";
import type { QuestionResponse } from "../../src/questions/questions.types.js";
import type {
  FetchOutcome,
  FixtureSource,
} from "../../src/sources/sources.types.js";

// ── snapshot.ts ─────────────────────────────────────────────────────

/**
 * Readable side of the recorded embedding snapshot. `vectors.bin` only holds
 * Float32LE numbers; this manifest says what each range of bytes is.
 */
export interface SnapshotManifest {
  formatVersion: 1;
  embeddingModel: string;
  dimensions: number;
  distance: "Cosine";
  recordedAt: string;
  sources: SnapshotSource[];
  questions: SnapshotQuestion[];
}

/** One fixture Source as it was indexed for the snapshot. */
export interface SnapshotSource {
  key: string;
  url: string;
  audience: Audience;
  academicYear: string;
  documentId: string;
  versionId: string;
  contentHash: string;
  chunks: SnapshotChunk[];
}

/** One stored chunk: its Qdrant point and where its vector lives. */
export interface SnapshotChunk {
  pointId: string;
  payload: ChunkPayload;
  /** sha256 (hex) of the chunk's embeddingText, used by the drift guard. */
  embeddingTextHash: string;
  offsetBytes: number;
  lengthFloats: number;
}

/** Query vector of one reference question. */
export interface SnapshotQuestion {
  id: string;
  /** sha256 (hex) of the question text, so a reworded question is detected. */
  textHash: string;
  offsetBytes: number;
  lengthFloats: number;
}

/** A snapshot loaded from disk with accessors over its vectors. */
export interface LoadedSnapshot {
  manifest: SnapshotManifest;
  vectorOf(offsetBytes: number, lengthFloats: number): number[];
  chunkPoints(): VectorPoint[];
  questionVector(id: string): number[];
}

// ── corpus.ts ───────────────────────────────────────────────────────

/** A fixture Source chunked exactly as the IndexingWorker would chunk it. */
export interface ChunkedFixture {
  contentHash: string;
  chunks: Chunk[];
}

// ── reference set (fixtures/evaluations/questions.json) ─────────────

export interface EvaluationQuestion {
  id: string;
  question: string;
  audience: Audience;
  expectedStatus: "found" | "not_found";
  expectedSourceKeys: string[];
  expectedSections: string[];
  /** Facts every answer must state; compared normalized, as substrings. */
  requiredFacts: string[];
  /** Worst acceptable rank in the retrieval layer; defaults to 3. */
  maxRank?: number;
}

export interface EvaluationQuestionsFile {
  schema: string;
  academicYear: string;
  questions: EvaluationQuestion[];
}

// ── drift.ts ────────────────────────────────────────────────────────

/** Everything the snapshot drift guards compare. */
export interface SnapshotDriftInput {
  manifest: SnapshotManifest;
  fixtures: FixtureSource[];
  questions: EvaluationQuestion[];
  chunkOf(source: FixtureSource): ChunkedFixture;
}

// ── audit.ts ────────────────────────────────────────────────────────

/** Outcome of re-fetching one fixture Source from its real URL. */
export interface AuditSourceResult {
  key: string;
  url: string;
  status: "unchanged" | "changed" | "unreachable";
  detail: string | null;
}

/** Drift of the fixtures against the live Sources and production inventory. */
export interface AuditReport {
  manifestSources: number;
  /** Sources registered in production; null when the Admin API was not queried. */
  productionSources: number | null;
  changed: string[];
  missing: string[];
  addedInProduction: string[];
  recordedAt: string;
  ageDays: number;
  sources: AuditSourceResult[];
}

export interface AuditInput {
  manifest: FixtureSource[];
  snapshot: SnapshotManifest;
  fetchPage(source: FixtureSource): Promise<FetchOutcome>;
  /** Lists production Source URLs; null skips the inventory comparison. */
  listProductionUrls: (() => Promise<string[]>) | null;
  now: Date;
}

// ── checks.ts (dictamen A) ──────────────────────────────────────────

/** A chunk the harness put in the model's context. */
export interface InjectedChunk {
  chunkId: string;
  text: string;
}

export const checkFailureCodes = [
  "STATUS",
  "MISSING_FACT",
  "INVENTED_NUMBER",
  "FOREIGN_CITATION",
  "URL_IN_ANSWER",
] as const;
export type CheckFailureCode = (typeof checkFailureCodes)[number];

export interface CheckFailure {
  code: CheckFailureCode;
  detail: string;
}

export interface AnswerChecks {
  passed: boolean;
  failures: CheckFailure[];
}

export interface CheckAnswerInput {
  question: EvaluationQuestion;
  response: QuestionResponse;
  /** Chunk ids the model cited, read from its raw decision. */
  citedChunkIds: string[];
  injected: InjectedChunk[];
  injectedIds: Set<string>;
}
