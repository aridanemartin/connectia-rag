import type { ModelProvider } from "../infra/models/models.types.js";
import type {
  CleanupJob,
  IndexingJob,
} from "../infra/persistence/persistence.types.js";
import type { VectorStore } from "../questions/questions.types.js";
import type { Clock } from "../shared/shared.types.js";
import type { Source, VersionWarning } from "../sources/sources.types.js";
import type {
  DocumentVersion,
  SectionChunkInput,
  SectionChunkResult,
} from "./document.types.js";

// ── cleanup.worker.ts ───────────────────────────────────────────────

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface CleanupJobLeaseRepository {
  leaseNext(owner: string, leaseMs: number): CleanupJob | undefined;
  retry(
    jobId: string,
    owner: string,
    code: string,
    message: string,
    delayMs: number,
  ): CleanupJob;
  complete(jobId: string, owner: string): boolean;
  recoverExpired(): number;
}

export interface CleanupVectorStore {
  deleteVersion(versionId: string): Promise<void>;
}

export interface CleanupWorkerDependencies {
  jobs: CleanupJobLeaseRepository;
  vectorStore: CleanupVectorStore;
  clock: Clock;
  owner: string;
  leaseMs: number;
  pollIntervalMs: number;
  sleep?: SleepFn;
}

// ── indexing.worker.ts ──────────────────────────────────────────────

export type ProcessingStage =
  | "chunking"
  | "embedding"
  | "storing"
  | "finalizing";

export interface IndexingJobLeaseRepository {
  leaseNext(owner: string, leaseMs: number): IndexingJob | undefined;
  find(jobId: string): IndexingJob | undefined;
  progress(
    jobId: string,
    owner: string,
    stage: string,
    progress: number,
  ): IndexingJob;
  complete(jobId: string, owner: string): IndexingJob;
  fail(
    jobId: string,
    owner: string,
    code: string,
    message: string,
  ): IndexingJob;
  release(jobId: string, owner: string): IndexingJob;
  recoverExpired(): number;
}

export interface IndexingDocumentRepository {
  findVersion(versionId: string): DocumentVersion | undefined;
  listVersions(documentId: string): DocumentVersion[];
  markReady(versionId: string): DocumentVersion;
  markFailed(versionId: string): DocumentVersion;
  setWarnings(
    versionId: string,
    warnings: readonly VersionWarning[],
  ): DocumentVersion;
  activate(documentId: string, versionId: string): DocumentVersion;
}

export interface IndexingSourceRepository {
  find(sourceId: string): Source | null;
}

/** Splits an extracted document synchronously into canonical section chunks. */
export interface ExtractedDocumentChunker {
  split(input: SectionChunkInput): SectionChunkResult;
}

export interface IndexingWorkerDependencies {
  jobs: IndexingJobLeaseRepository;
  documents: IndexingDocumentRepository;
  sources: IndexingSourceRepository;
  chunker: ExtractedDocumentChunker;
  models: Pick<ModelProvider, "embedDocuments">;
  vectorStore: Pick<
    VectorStore,
    "ensureCollection" | "upsert" | "deleteVersion"
  >;
  clock: Clock;
  owner: string;
  leaseMs: number;
  embedBatchSize: number;
  pollIntervalMs: number;
  embeddingDimensions: number;
  sleep?: SleepFn;
}
