import { setTimeout as setTimeoutPromise } from "node:timers/promises";
import type { Chunk } from "../documents/document.types.js";
import { TextChunkingError } from "../documents/text-chunker.js";
import {
  type IndexingJob,
  LeaseLostError,
} from "../persistence/repositories/indexing-job.repository.js";
import { VectorStoreError } from "../rag/qdrant-vector-store.js";
import type { ChunkPayload } from "../rag/rag.types.js";
import type { ExtractedDocument } from "../sources/sources.types.js";
import type {
  IndexingWorkerDependencies,
  ProcessingStage,
} from "./workers.types.js";

export const INDEXING_STAGES = {
  extracting: 15,
  chunking: 35,
  embedding: 55,
  storing: 85,
  finalizing: 95,
  completed: 100,
} as const;

const RETRY_DELAYS_MS = [250, 500, 1000] as const;

/**
 * Classifies a caught error as a typed transient dependency failure eligible
 * for bounded retry. Everything else — including a bare `Error`, any
 * `TextChunkingError`, or `VectorStoreError` — is
 * treated as non-transient and must fail immediately on first attempt.
 */
export function isTransientDependencyError(error: unknown): boolean {
  return classifyTransient(error, 0);
}

function classifyTransient(error: unknown, depth: number): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const name =
    "name" in error && typeof error.name === "string" ? error.name : undefined;
  if (name === "AbortError" || name === "TimeoutError") {
    return true;
  }
  const code =
    "code" in error && typeof error.code === "string" ? error.code : undefined;
  if (
    code !== undefined &&
    (
      [
        "ECONNREFUSED",
        "ECONNRESET",
        "ETIMEDOUT",
        "EAI_AGAIN",
        "EPIPE",
        "ENOTFOUND",
      ] as const
    ).includes(code as never)
  ) {
    return true;
  }
  const status =
    "status" in error && typeof error.status === "number"
      ? error.status
      : "statusCode" in error && typeof error.statusCode === "number"
        ? error.statusCode
        : undefined;
  if (status !== undefined && (status === 429 || status >= 500)) {
    return true;
  }
  if (
    depth === 0 &&
    "cause" in error &&
    error.cause !== undefined &&
    error.cause !== error
  ) {
    return classifyTransient(error.cause, depth + 1);
  }
  return false;
}

/**
 * Parses the job's `extractedJson`. Only the outer shape is checked: the
 * document was produced by a Source extractor before being enqueued.
 */
function parseExtractedDocument(json: string): ExtractedDocument {
  const value: unknown = JSON.parse(json);
  if (
    typeof value !== "object" ||
    value === null ||
    !("title" in value) ||
    typeof value.title !== "string" ||
    !("blocks" in value) ||
    !Array.isArray(value.blocks)
  ) {
    throw new Error("The extracted document of the job is malformed");
  }
  return value as ExtractedDocument;
}

function chunkPayload(chunk: Chunk): ChunkPayload {
  return {
    documentId: chunk.documentId,
    versionId: chunk.versionId,
    documentTitle: chunk.documentTitle,
    academicYear: chunk.academicYear,
    page: chunk.page,
    section: chunk.section,
    chunkIndex: chunk.chunkIndex,
    contentHash: chunk.contentHash,
    text: chunk.text,
  };
}

/**
 * Background loop that processes leased indexing jobs — each carrying a
 * Source's extracted document — through read, chunk, embed, and store stages, updating progress and safely releasing or
 * failing jobs on shutdown or errors. Key methods: runOnce(), start(signal).
 */
export class IndexingWorker {
  private signal: AbortSignal = new AbortController().signal;

  constructor(private readonly deps: IndexingWorkerDependencies) {}

  async runOnce(): Promise<"processed" | "idle"> {
    const job = this.deps.jobs.leaseNext(this.deps.owner, this.deps.leaseMs);
    if (!job) {
      return "idle";
    }
    await this.process(job);
    return "processed";
  }

  async start(signal: AbortSignal): Promise<void> {
    this.signal = signal;
    while (!signal.aborted) {
      let outcome: "processed" | "idle";
      try {
        outcome = await this.runOnce();
      } catch {
        // Defensive: infrastructure errors (e.g. a broken DB) back off
        // instead of crashing the loop.
        outcome = "idle";
      }
      if (signal.aborted) {
        return;
      }
      if (outcome === "idle") {
        await this.abortAwareSleep(this.deps.pollIntervalMs, signal);
      }
    }
  }

  /**
   * Processes the leased job to a terminal outcome. At each stage boundary — a natural safe point between
   * discrete units of work — it checks whether shutdown has been requested
   * and, if so, proactively releases the lease back to `queued` instead of
   * abandoning it for `recoverExpired()` to reclaim after the full lease
   * duration elapses.
   */
  private async process(job: IndexingJob): Promise<void> {
    let stage: ProcessingStage = "extracting";
    try {
      if (this.releaseIfStopping(job)) {
        return;
      }
      const version = this.deps.documents.findVersion(job.versionId);
      if (!version) {
        throw new Error("La versión del documento no existe.");
      }

      this.deps.jobs.progress(
        job.id,
        this.deps.owner,
        "extracting",
        INDEXING_STAGES.extracting,
      );
      const document = parseExtractedDocument(job.extractedJson);

      if (this.releaseIfStopping(job)) {
        return;
      }
      stage = "chunking";
      this.deps.jobs.progress(
        job.id,
        this.deps.owner,
        "chunking",
        INDEXING_STAGES.chunking,
      );
      const chunks = await this.deps.chunker.split({
        documentId: job.documentId,
        versionId: job.versionId,
        documentTitle: version.title,
        academicYear: version.academicYear,
        document,
      });

      if (this.releaseIfStopping(job)) {
        return;
      }
      stage = "embedding";
      this.deps.jobs.progress(
        job.id,
        this.deps.owner,
        "embedding",
        INDEXING_STAGES.embedding,
      );
      const vectors = await this.embedInBatches(chunks);

      if (this.releaseIfStopping(job)) {
        return;
      }
      stage = "storing";
      this.deps.jobs.progress(
        job.id,
        this.deps.owner,
        "storing",
        INDEXING_STAGES.storing,
      );
      await this.withRetry(
        () =>
          this.deps.vectorStore.ensureCollection(this.deps.embeddingDimensions),
        isTransientDependencyError,
      );
      const points = chunks.map((chunk, index) => ({
        id: chunk.pointId,
        vector: vectors[index] ?? [],
        payload: chunkPayload(chunk),
      }));
      await this.withRetry(
        () => this.deps.vectorStore.upsert(points),
        isTransientDependencyError,
      );

      if (this.releaseIfStopping(job)) {
        return;
      }
      stage = "finalizing";
      this.deps.jobs.progress(
        job.id,
        this.deps.owner,
        "finalizing",
        INDEXING_STAGES.finalizing,
      );
      this.deps.documents.markReady(job.versionId);

      this.deps.jobs.complete(job.id, this.deps.owner);
    } catch (error) {
      if (error instanceof LeaseLostError) {
        // Another owner already reclaimed this job's fate; attempt no
        // further mutation and let that owner (or a future recoverExpired())
        // sort it out.
        return;
      }
      try {
        await this.handleTerminalFailure(job, error, stage);
      } catch {
        // A job we already tried and failed to fail must never crash the
        // loop.
      }
    }
  }

  /**
   * Safe-point check: if shutdown has been requested, proactively hand the
   * lease back via `release()` instead of continuing into the next stage.
   * Returns `true` when the caller must stop processing this job.
   */
  private releaseIfStopping(job: IndexingJob): boolean {
    if (!this.signal.aborted) {
      return false;
    }
    try {
      this.deps.jobs.release(job.id, this.deps.owner);
    } catch (error) {
      if (!(error instanceof LeaseLostError)) {
        throw error;
      }
      // Another owner already took it; nothing more for us to do.
    }
    return true;
  }

  /**
   * Removes the version's vectors, marks it FAILED (best effort) and records
   * the job's safe failure; a lease lost meanwhile is left to its new owner.
   */
  private async handleTerminalFailure(
    job: IndexingJob,
    error: unknown,
    stage: ProcessingStage,
  ): Promise<void> {
    await this.deps.vectorStore
      .deleteVersion(job.versionId)
      .catch(() => undefined);
    try {
      this.deps.documents.markFailed(job.versionId);
    } catch {
      // Best-effort: the version may have already transitioned or been
      // touched concurrently. This must never block the fail() call below.
    }
    const { code, message } = this.classifyError(error, stage);
    try {
      this.deps.jobs.fail(job.id, this.deps.owner, code, message);
    } catch (failError) {
      if (!(failError instanceof LeaseLostError)) {
        throw failError;
      }
    }
  }

  private classifyError(
    error: unknown,
    stage: ProcessingStage,
  ): { code: string; message: string } {
    if (error instanceof TextChunkingError) {
      return { code: error.code, message: error.message };
    }
    if (error instanceof VectorStoreError) {
      return {
        code: error.code,
        message: "No se ha podido almacenar el contenido indexado.",
      };
    }
    if (stage === "embedding") {
      return {
        code: "EMBEDDING_GENERATION_FAILED",
        message: "No se han podido generar los embeddings del documento.",
      };
    }
    if (stage === "storing") {
      return {
        code: "VECTOR_STORE_UNAVAILABLE",
        message: "No se ha podido almacenar el contenido indexado.",
      };
    }
    return {
      code: "INDEXING_FAILED",
      message: "No se ha podido completar la indexación.",
    };
  }

  private async embedInBatches(chunks: readonly Chunk[]): Promise<number[][]> {
    const texts = chunks.map((chunk) => chunk.text);
    const vectors: number[][] = [];
    for (
      let start = 0;
      start < texts.length;
      start += this.deps.embedBatchSize
    ) {
      const batch = texts.slice(start, start + this.deps.embedBatchSize);
      const batchVectors = await this.withRetry(
        () => this.deps.models.embedDocuments(batch),
        isTransientDependencyError,
      );
      vectors.push(...batchVectors);
    }
    return vectors;
  }

  private async withRetry<T>(
    operation: () => Promise<T>,
    isTransient: (error: unknown) => boolean,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (!isTransient(error) || attempt === RETRY_DELAYS_MS.length) {
          throw error;
        }
        await this.sleep(RETRY_DELAYS_MS[attempt] ?? 0);
      }
    }
    throw lastError;
  }

  private sleep(ms: number): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms) : setTimeoutPromise(ms);
  }

  private async abortAwareSleep(
    ms: number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await setTimeoutPromise(ms, undefined, { signal });
    } catch {
      // Resolve immediately on early cancellation instead of throwing.
    }
  }
}
