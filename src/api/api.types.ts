import type { Logger } from "pino";
import type { Audience } from "../access/access.types.js";
import type { AppConfig } from "../config/config.types.js";
import type {
  DocumentStore,
  DocumentVersionState,
  LifecycleReader,
  VersionWarning,
} from "../documents/document.types.js";
import type { Readiness } from "../health/health.types.js";
import type { DatabaseConnection } from "../infra/persistence/persistence.types.js";
import type { VectorStore } from "../infra/vector-store/vector-store.types.js";
import type { QuestionAnswerer } from "../questions/questions.types.js";
import type { ActivityTracking } from "../shared/shared.types.js";
import type { SourceChecker, SourceStore } from "../sources/sources.types.js";

// ── app.ts ──────────────────────────────────────────────────────────

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  readiness: Readiness;
  lifecycle: LifecycleReader;
  questionService: QuestionAnswerer;
  activity: ActivityTracking;
  admin: AdminRouteDependencies;
}

// ── routes/admin.ts ─────────────────────────────────────────────────

export interface AdminRouteDependencies {
  sources: Pick<
    SourceStore,
    | "create"
    | "find"
    | "list"
    | "update"
    | "delete"
    | "activeVersionIdsForAudiences"
  >;
  documents: Pick<
    DocumentStore,
    "archiveDocumentVersions" | "findVersion" | "listVersions"
  >;
  vectorStore: Pick<VectorStore, "listVersion">;
  sourceChecks: Pick<SourceChecker, "check">;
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
  questionService: QuestionAnswerer;
  lifecycle: LifecycleReader;
  activity?: ActivityTracking;
}
