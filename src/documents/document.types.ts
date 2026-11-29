import type { DiagnosticsService } from "../diagnostics/diagnostics.service.js";
import type { DatabaseConnection } from "../persistence/persistence.types.js";
import type { DocumentRepository } from "../persistence/repositories/document.repository.js";
import type { IndexingJobRepository } from "../persistence/repositories/indexing-job.repository.js";
import type { SourceRepository } from "../persistence/repositories/source.repository.js";
import type { QuestionService } from "../rag/question.service.js";
import type { ChunkPayload, VectorStore } from "../rag/rag.types.js";
import type { SourceCheckService } from "../sources/source-check.service.js";
import type { SourceScheduler } from "../sources/source-scheduler.js";
import type {
  Audience,
  ExtractedBlock,
  ExtractedDocument,
  ExtractedLink,
  VersionWarning,
} from "../sources/sources.types.js";
import type { CleanupWorker } from "../workers/cleanup.worker.js";
import type { IndexingWorker } from "../workers/indexing.worker.js";
import type { LifecycleService } from "./lifecycle.service.js";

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

// ── indexing.service.ts ─────────────────────────────────────────────

export interface IndexingComposition {
  jobs: Pick<IndexingJobRepository, "find">;
  worker: IndexingWorker;
  lifecycle: LifecycleService;
  cleanupWorker: CleanupWorker;
  questionService: QuestionService;
  sources: SourceRepository;
  documents: DocumentRepository;
  sourceChecks: SourceCheckService;
  scheduler: SourceScheduler;
  vectorStore: VectorStore;
  diagnostics: DiagnosticsService;
  database: DatabaseConnection;
  recoverExpiredJobs(): number;
  recoverExpiredCleanupJobs(): number;
  close(): void;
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
 * Thrown when a persistence write conflicts with existing data (e.g. a
 * duplicate Source URL or a version id reused with different content).
 */
export class PersistenceConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PersistenceConflictError";
  }
}

/**
 * Thrown when a requested entity is not found in the database.
 */
export class PersistenceNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PersistenceNotFoundError";
  }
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
