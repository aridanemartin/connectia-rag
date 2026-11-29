import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AppConfig } from "../config/config.types.js";
import { DiagnosticsService } from "../diagnostics/diagnostics.service.js";
import { OllamaProvider } from "../models/ollama-provider.js";
import { closeDatabase, openDatabase } from "../persistence/database.js";
import { migrate } from "../persistence/migrate.js";
import { CleanupRepository } from "../persistence/repositories/cleanup.repository.js";
import { DiagnosticsRepository } from "../persistence/repositories/diagnostics.repository.js";
import { DocumentRepository } from "../persistence/repositories/document.repository.js";
import { IndexingJobRepository } from "../persistence/repositories/indexing-job.repository.js";
import { GenerationGate } from "../rag/generation-gate.js";
import { QdrantVectorStore } from "../rag/qdrant-vector-store.js";
import { QuestionService } from "../rag/question.service.js";
import { type Clock, systemClock } from "../shared/clock.js";
import { CleanupWorker } from "../workers/cleanup.worker.js";
import { IndexingWorker } from "../workers/indexing.worker.js";
import type { ExtractedDocumentChunker } from "../workers/workers.types.js";
import type { IndexingComposition } from "./document.types.js";
import { LifecycleService } from "./lifecycle.service.js";

export type { IndexingComposition } from "./document.types.js";

/**
 * Stand-in chunker for the worker: indexing extracted Source documents by
 * section is not wired yet, so every job fails with a safe error instead of
 * indexing partial content.
 */
const unavailableSectionChunker: ExtractedDocumentChunker = {
  split: async () => {
    throw new Error("Section chunking of extracted documents is not wired");
  },
};

export function createIndexingComposition(
  config: AppConfig,
  clock: Clock = systemClock,
): IndexingComposition {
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
    const cleanups = new CleanupRepository(database, clock);
    const lifecycle = new LifecycleService(documents);
    const owner = randomUUID();
    const cleanupOwner = randomUUID();
    const models = new OllamaProvider(config);
    const vectorStore = new QdrantVectorStore(config);
    const worker = new IndexingWorker({
      jobs,
      documents,
      chunker: unavailableSectionChunker,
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
      diagnostics,
    });
    return {
      jobs,
      worker,
      lifecycle,
      cleanupWorker,
      questionService,
      diagnostics,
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
