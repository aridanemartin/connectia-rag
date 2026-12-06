import type { Audience } from "../access/access.types.js";
import type { ModelProvider } from "../infra/models/models.types.js";
import type {
  ChunkPayload,
  VectorStore,
} from "../infra/vector-store/vector-store.types.js";
import type { Clock } from "../shared/shared.types.js";
import type {
  EnqueueIndexingJobInput,
  ExtractedBlock,
  ExtractedDocument,
  ExtractedLink,
  NewIndexingVersion,
  Source,
} from "../sources/sources.types.js";

export const documentVersionStates = [
  "INDEXING",
  "READY",
  "ACTIVE",
  "FAILED",
  "ARCHIVED",
] as const;

export type DocumentVersionState = (typeof documentVersionStates)[number];

export interface IndexingDocumentInput {
  documentId: string;
  versionId: string;
  title: string;
  academicYear: string;
  description?: string | null;
  contentHash: string;
}

export interface DocumentVersion {
  id: string;
  documentId: string;
  title: string;
  description: string | null;
  academicYear: string;
  contentHash: string;
  state: DocumentVersionState;
  createdAt: string;
  updatedAt: string;
  readyAt: string | null;
  activatedAt: string | null;
  archivedAt: string | null;
  failedAt: string | null;
  /** Normalized characters of the indexed text (0 for legacy PDF versions). */
  textLength: number;
  warnings: VersionWarning[];
}

// ── lifecycle.service.ts ────────────────────────────────────────────

export interface LifecycleServiceReader {
  activate(documentId: string, versionId: string): DocumentVersion;
  archive(documentId: string, versionId: string): DocumentVersion;
  previewVersionIds(documentId: string, versionId: string): string[];
}

export interface LifecycleSourceReader {
  activeVersionIdsForAudiences(audiences: readonly Audience[]): string[];
}

export interface LifecycleReader {
  activate(documentId: string, versionId: string): DocumentVersion;
  archive(documentId: string, versionId: string): DocumentVersion;
  allowedActiveVersions(audience: Audience): string[];
  allowedPreviewVersions(documentId: string, versionId: string): string[];
}

// ── section-chunker.ts ──────────────────────────────────────────────

export interface Chunk extends ChunkPayload {
  pointId: string;
  embeddingText: string;
}

export interface SectionChunkInput {
  documentId: string;
  versionId: string;
  documentTitle: string;
  academicYear: string;
  contentHash: string;
  document: ExtractedDocument;
}

export interface SectionChunkResult {
  chunks: Chunk[];
  sectionCount: number;
  /** Total normalized characters of the chunked sections (overlap excluded). */
  textLength: number;
  warnings: VersionWarning[];
}

/** Section of the heading tree while it is being merged and split. */
export interface DraftSection {
  name: string;
  level: number;
  /** Position in document order; identity of the section. */
  id: number;
  /** `id` of the enclosing section, -1 for top-level ones. */
  parentId: number;
  path: string[];
  blocks: ExtractedBlock[];
}

/** One rendered block: normalized text plus the links it carries. */
export interface RenderedBlock {
  text: string;
  links: ExtractedLink[];
}

/**
 * Thrown when a document version state transition is not allowed (e.g.
 * trying to activate a version that is not READY).
 */
export class InvalidStateTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidStateTransitionError";
  }
}

// ── Persistence of Versiones and jobs ───────────────────────────────

/** Stores Versiones of Documentos; implemented by DocumentRepository. */
export interface DocumentStore {
  upsertIndexing(input: IndexingDocumentInput): DocumentVersion;
  findVersion(versionId: string): DocumentVersion | undefined;
  markReady(versionId: string): DocumentVersion;
  markFailed(versionId: string): DocumentVersion;
  activate(documentId: string, versionId: string): DocumentVersion;
  archive(documentId: string, versionId: string): DocumentVersion;
  createIndexingVersion(input: NewIndexingVersion): DocumentVersion;
  latestComparableVersion(documentId: string): DocumentVersion | null;
  setWarnings(
    versionId: string,
    warnings: readonly VersionWarning[],
  ): DocumentVersion;
  listVersions(documentId: string): DocumentVersion[];
  archiveDocumentVersions(documentId: string): DocumentVersion[];
  activeVersionIds(): string[];
  activeVersionIdsByDocumentIds(documentIds: readonly string[]): string[];
  previewVersionIds(documentId: string, versionId: string): string[];
}

export interface DocumentVersionRow {
  id: string;
  document_id: string;
  title: string;
  description: string | null;
  academic_year: string;
  content_hash: string;
  state: DocumentVersionState;
  created_at: string;
  updated_at: string;
  ready_at: string | null;
  activated_at: string | null;
  archived_at: string | null;
  failed_at: string | null;
  text_length: number;
  warnings: string;
}

export type CleanupJobStatus = "queued" | "processing";

export interface CleanupJob {
  id: string;
  versionId: string;
  status: CleanupJobStatus;
  attempts: number;
  availableAt: string;
  leaseOwner: string | null;
  leaseUntil: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CleanupJobRow {
  id: string;
  version_id: string;
  status: CleanupJobStatus;
  attempts: number;
  available_at: string;
  lease_owner: string | null;
  lease_until: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export const indexingJobStatuses = [
  "queued",
  "processing",
  "completed",
  "failed",
] as const;

export type IndexingJobStatus = (typeof indexingJobStatuses)[number];

export interface IndexingJob extends EnqueueIndexingJobInput {
  status: IndexingJobStatus;
  stage: string;
  progress: number;
  attempts: number;
  leaseOwner: string | null;
  leaseUntil: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface IndexingJobRow {
  id: string;
  document_id: string;
  version_id: string;
  source_id: string;
  extracted_json: string;
  status: IndexingJobStatus;
  stage: string;
  progress: number;
  attempts: number;
  lease_owner: string | null;
  lease_until: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

/** Indexing jobs; implemented by IndexingJobRepository. */
export interface IndexingJobStore extends IndexingJobLeaseRepository {
  enqueue(input: EnqueueIndexingJobInput): IndexingJob;
}

/** Cleanup jobs; implemented by CleanupRepository. */
export interface CleanupJobStore extends CleanupJobLeaseRepository {
  enqueue(versionId: string): CleanupJob;
  find(jobId: string): CleanupJob | undefined;
  findByVersion(versionId: string): CleanupJob | undefined;
  list(): CleanupJob[];
}

/** A polling worker; implemented by IndexingWorker and CleanupWorker. */
export interface BackgroundWorker {
  runOnce(): Promise<"processed" | "idle">;
  start(signal: AbortSignal): Promise<void>;
}

// ── Version activation ──────────────────────────────────────────────

/** Non-fatal finding about a Source version that a reviewer should see. */
export const versionWarningCodes = [
  "IMAGE_ONLY_SECTION",
  "NO_SECTIONS",
  "TEXT_SHRANK",
  "ACADEMIC_YEAR_MISMATCH",
  "REVIEW_REQUIRED",
] as const;

export interface VersionWarning {
  code: (typeof versionWarningCodes)[number];
  message: string;
  section: string | null;
}

/** Facts about a freshly indexed candidate Version used to decide activation. */
export interface ActivationInput {
  requiresReview: boolean;
  sectionCount: number;
  textLength: number;
  activeTextLength: number | null;
  configuredAcademicYear: string;
  detectedAcademicYear: string | null;
}

/** Outcome of the activation policy: activate or hold for review, with warnings. */
export interface ActivationDecision {
  activate: boolean;
  warnings: VersionWarning[];
}

// ── version-diff.ts ─────────────────────────────────────────────────

export interface ChunkView {
  chunkIndex: number;
  section: string;
  sectionPath: string[];
  characters: number;
  text: string;
  links: ExtractedLink[];
}

export interface ChangedChunk {
  before: ChunkView;
  after: ChunkView;
}

export interface VersionDiff {
  againstVersionId: string | null;
  added: ChunkView[];
  removed: ChunkView[];
  changed: ChangedChunk[];
  unchangedCount: number;
}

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
