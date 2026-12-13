import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AppConfig } from "../config/config.types.js";
import { DiagnosticsRepository } from "../diagnostics/diagnostics.repository.js";
import { DiagnosticsService } from "../diagnostics/diagnostics.service.js";
import { CleanupRepository } from "../documents/cleanup.repository.js";
import { CleanupWorker } from "../documents/cleanup.worker.js";
import { DocumentRepository } from "../documents/document.repository.js";
import { IndexingWorker } from "../documents/indexing.worker.js";
import { IndexingJobRepository } from "../documents/indexing-job.repository.js";
import { LifecycleService } from "../documents/lifecycle.service.js";
import { SectionChunker } from "../documents/section-chunker.js";
import { GenerationGate } from "../infra/models/generation-gate.js";
import { OllamaProvider } from "../infra/models/ollama-provider.js";
import { closeDatabase, openDatabase } from "../infra/persistence/database.js";
import { migrate } from "../infra/persistence/migrate.js";
import { QdrantVectorStore } from "../infra/vector-store/qdrant-vector-store.js";
import { QuestionService } from "../questions/question.service.js";
import { TraceRepository } from "../questions/trace.repository.js";
import { systemClock } from "../shared/clock.js";
import type { Clock } from "../shared/shared.types.js";
import { SafeFetcher } from "../sources/safe-fetcher.js";
import { SourceRepository } from "../sources/source.repository.js";
import { SourceCheckService } from "../sources/source-check.service.js";
import { SourceScheduler } from "../sources/source-scheduler.js";
import type { Composition } from "./composition.types.js";

export type { Composition } from "./composition.types.js";

export function createComposition(
  config: AppConfig,
  clock: Clock = systemClock,
): Composition {
  if (config.DATABASE_PATH !== ":memory:") {
    mkdirSync(dirname(resolve(config.DATABASE_PATH)), {
      recursive: true,
      mode: 0o700,
    });
  }
  const database = openDatabase(config.DATABASE_PATH);
  try {
    migrate(database);
    const jobs = new IndexingJobRepository(database, clock);
    const documents = new DocumentRepository(database, clock);
    const sources = new SourceRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const lifecycle = new LifecycleService(documents, sources);
    const owner = randomUUID();
    const cleanupOwner = randomUUID();
    const models = new OllamaProvider(config);
    const vectorStore = new QdrantVectorStore(config);
    const worker = new IndexingWorker({
      jobs,
      documents,
      sources,
      chunker: new SectionChunker(),
      models,
      vectorStore,
      clock,
      owner,
      leaseMs: config.INDEXING_LEASE_MS,
      embedBatchSize: config.INDEXING_EMBED_BATCH_SIZE,
      pollIntervalMs: config.INDEXING_POLL_INTERVAL_MS,
      embeddingDimensions: config.EMBEDDING_DIMENSIONS,
    });
    const cleanupWorker = new CleanupWorker({
      jobs: cleanups,
      vectorStore,
      clock,
      owner: cleanupOwner,
      leaseMs: config.INDEXING_LEASE_MS,
      pollIntervalMs: config.INDEXING_POLL_INTERVAL_MS,
    });
    const diagnosticsRepository = new DiagnosticsRepository(database, clock);
    const diagnostics = new DiagnosticsService({
      repository: diagnosticsRepository,
      enabled: config.DIAGNOSTICS_ENABLED,
      ttlHours: config.DIAGNOSTICS_TTL_HOURS,
      clock,
    });
    const traces = new TraceRepository(database, clock);
    const questionService = new QuestionService({
      model: models,
      vectorStore,
      gate: new GenerationGate({
        concurrency: config.MAX_ACTIVE_GENERATIONS,
        maxQueued: config.MAX_QUEUED_GENERATIONS,
        timeoutMs: config.QUESTION_QUEUE_TIMEOUT_MS,
      }),
      topK: config.RAG_TOP_K,
      scoreThreshold: config.RAG_SCORE_THRESHOLD,
      historyTurns: config.RAG_HISTORY_TURNS,
      sources,
      clock,
      diagnostics,
      traces,
      embeddingModel: config.OLLAMA_EMBEDDING_MODEL,
    });
    const sourceChecks = new SourceCheckService({
      database,
      sources,
      documents,
      jobs,
      fetcher: new SafeFetcher({
        allowedHosts: config.SOURCE_ALLOWED_HOSTS,
        timeoutMs: config.SOURCE_FETCH_TIMEOUT_MS,
        maxBytes: config.SOURCE_MAX_BYTES,
        allowLocalHttp: config.SOURCE_ALLOW_LOCAL_HTTP,
      }),
      clock,
      failureArchiveThreshold: config.SOURCE_FAILURE_ARCHIVE_THRESHOLD,
    });
    const scheduler = new SourceScheduler({
      checks: sourceChecks,
      intervalMs: config.SOURCE_CHECK_INTERVAL_MS,
      clock,
    });
    return {
      jobs,
      worker,
      lifecycle,
      cleanupWorker,
      questionService,
      sources,
      documents,
      sourceChecks,
      scheduler,
      vectorStore,
      diagnostics,
      traces,
      database,
      recoverExpiredJobs: () => jobs.recoverExpired(),
      recoverExpiredCleanupJobs: () => cleanups.recoverExpired(),
      close: () => closeDatabase(database),
    };
  } catch (error) {
    closeDatabase(database);
    throw error;
  }
}
