import type { Logger } from "pino";
import type { AppConfig } from "../config/config.types.js";
import type {
  DocumentVersionState,
  LifecycleReader,
} from "../documents/document.types.js";
import type { Readiness } from "../health/health.types.js";
import type { DatabaseConnection } from "../persistence/persistence.types.js";
import type { DocumentRepository } from "../persistence/repositories/document.repository.js";
import type { SourceRepository } from "../persistence/repositories/source.repository.js";
import type { QuestionService } from "../rag/question.service.js";
import type { VectorStore } from "../rag/rag.types.js";
import type { ActivityTracker } from "../shared/activity-tracker.js";
import type { SourceCheckService } from "../sources/source-check.service.js";
import type {
  Audience,
  ExtractedLink,
  VersionWarning,
} from "../sources/sources.types.js";

// ── app.ts ──────────────────────────────────────────────────────────

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  readiness: Readiness;
  lifecycle: LifecycleReader;
  questionService: Pick<QuestionService, "ask">;
  activity: ActivityTracker;
  admin: AdminRouteDependencies;
}

// ── routes/admin.ts ─────────────────────────────────────────────────

export interface AdminRouteDependencies {
  sources: Pick<
    SourceRepository,
    | "create"
    | "find"
    | "list"
    | "update"
    | "delete"
    | "activeVersionIdsForAudiences"
  >;
  documents: Pick<
    DocumentRepository,
    "archiveDocumentVersions" | "findVersion" | "listVersions"
  >;
  vectorStore: Pick<VectorStore, "listVersion">;
  sourceChecks: Pick<SourceCheckService, "check">;
  database: DatabaseConnection;
  allowedHosts: readonly string[];
  onSourceChanged(sourceId: string): void;
}

export interface VersionSummary {
  versionId: string;
  state: DocumentVersionState;
  academicYear: string;
  contentHash: string;
  textLength: number;
  warnings: VersionWarning[];
  createdAt: string;
}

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

// ── middleware/authenticate.ts ──────────────────────────────────────

export interface ConsumerToken {
  token: Buffer;
  maxAudience: Audience;
}

// ── middleware/error-handler.ts ─────────────────────────────────────

export interface BodyParserError extends Error {
  type?: string;
  status?: number;
}

// ── middleware/request-id.ts ────────────────────────────────────────

declare module "express-serve-static-core" {
  interface Request {
    requestId: string;
    /** Highest Audience the caller's consumer token may declare (set by authenticate). */
    maxAudience?: Audience;
  }
}

// ── routes/questions.ts ─────────────────────────────────────────────

export interface QuestionRouteDependencies {
  questionService: Pick<QuestionService, "ask">;
  lifecycle: LifecycleReader;
  activity?: ActivityTracker;
}
