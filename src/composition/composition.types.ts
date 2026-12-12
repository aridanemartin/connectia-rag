import type { Diagnostics } from "../diagnostics/diagnostics.types.js";
import type {
  BackgroundWorker,
  DocumentStore,
  IndexingJobStore,
  LifecycleReader,
} from "../documents/document.types.js";
import type { DatabaseConnection } from "../infra/persistence/persistence.types.js";
import type { VectorStore } from "../infra/vector-store/vector-store.types.js";
import type {
  QuestionAnswerer,
  TraceStore,
} from "../questions/questions.types.js";
import type {
  SourceChecker,
  SourceSchedule,
  SourceStore,
} from "../sources/sources.types.js";

/** Every long-lived collaborator of the running service, wired once. */
export interface Composition {
  jobs: Pick<IndexingJobStore, "find">;
  worker: BackgroundWorker;
  lifecycle: LifecycleReader;
  cleanupWorker: BackgroundWorker;
  questionService: QuestionAnswerer;
  sources: SourceStore;
  documents: DocumentStore;
  sourceChecks: SourceChecker;
  scheduler: SourceSchedule;
  vectorStore: VectorStore;
  diagnostics: Diagnostics;
  traces: TraceStore;
  database: DatabaseConnection;
  recoverExpiredJobs(): number;
  recoverExpiredCleanupJobs(): number;
  close(): void;
}
