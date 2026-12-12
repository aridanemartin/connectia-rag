import { setTimeout as setTimeoutPromise } from "node:timers/promises";
import type { ChunkPayload } from "../infra/vector-store/vector-store.types.js";
import { VectorStoreError } from "../infra/vector-store/vector-store.types.js";
import { readErrorCode } from "../shared/errors.js";
import { isRecord } from "../shared/guards.js";
import { normalizedDocumentText } from "../sources/content-hash.js";
import type { ExtractedDocument } from "../sources/sources.types.js";
import { detectAcademicYear } from "./academic-year.js";
import { evaluateActivation } from "./activation-policy.js";
import type {
  BackgroundWorker,
  Chunk,
  IndexingWorkerDependencies,
  ProcessingStage,
} from "./document.types.js";
import { type IndexingJob, LeaseLostError } from "./indexing-job.repository.js";

export const INDEXING_STAGES = {
  chunking: 35,
  embedding: 55,
  storing: 85,
  finalizing: 95,
  completed: 100,
} as const;

const RETRY_DELAYS_MS = [250, 500, 1000] as const;

/**
 * Internal clean-abort signal used when the leased job disappeared or its
 * Version stopped being INDEXING (for example, after a Source is deleted).
 */
class IndexingInvalidatedError extends Error {}

/**
 * Classifies a caught error as a typed transient dependency failure eligible
 * for bounded retry. Everything else — including a bare `Error` or
 * `VectorStoreError` — is treated as non-transient and must fail immediately
 * on first attempt.
 */
export function isTransientDependencyError(error: unknown): boolean {
  return classifyTransient(error, 0);
}

function classifyTransient(error: unknown, depth: number): boolean {
  if (!isRecord(error)) {
    return false;
  }
  const name = typeof error.name === "string" ? error.name : undefined;
  if (name === "AbortError" || name === "TimeoutError") {
    return true;
  }
  const code = readErrorCode(error);
  if (
    code !== null &&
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
    typeof error.status === "number"
      ? error.status
      : typeof error.statusCode === "number"
        ? error.statusCode
        : undefined;
  if (status !== undefined && (status === 429 || status >= 500)) {
    return true;
  }
  if (depth === 0 && error.cause !== undefined && error.cause !== error) {
    return classifyTransient(error.cause, depth + 1);
  }
  return false;
}

/**
 * Parses the job's `extractedJson`. Only the outer shape is checked: the
 * document was produced by a Source extractor before being enqueued, so the
 * individual blocks are trusted rather than re-validated block by block.
 */
function parseExtractedDocument(json: string): ExtractedDocument {
  const value: unknown = JSON.parse(json);
  if (!isExtractedDocument(value)) {
    throw new Error("The extracted document of the job is malformed");
  }
  return value;
}

function isExtractedDocument(value: unknown): value is ExtractedDocument {
  return (
    isRecord(value) &&
    typeof value.title === "string" &&
    Array.isArray(value.blocks)
  );
}

/** Qdrant payload stored for a chunk; shared with the evaluation snapshot. */
export function chunkPayload(chunk: Chunk): ChunkPayload {
  return {
    documentId: chunk.documentId,
    versionId: chunk.versionId,
    documentTitle: chunk.documentTitle,
    academicYear: chunk.academicYear,
    sectionPath: [...chunk.sectionPath],
    section: chunk.section,
    chunkIndex: chunk.chunkIndex,
    contentHash: chunk.contentHash,
    text: chunk.text,
    links: chunk.links.map((link) => ({ ...link })),
  };
}

/**
 * Background loop that processes leased indexing jobs — each carrying a
 * Source's extracted document — through read, chunk, embed, and store stages, updating progress and safely releasing or
 * failing jobs on shutdown or errors. Key methods: runOnce(), start(signal).
 */
export class IndexingWorker implements BackgroundWorker {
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
    let stage: ProcessingStage = "chunking";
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
        "chunking",
        INDEXING_STAGES.chunking,
      );
      const document = parseExtractedDocument(job.extractedJson);
      const chunking = this.deps.chunker.split({
        documentId: job.documentId,
        versionId: job.versionId,
        documentTitle: version.title,
        academicYear: version.academicYear,
        contentHash: version.contentHash,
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
      const vectors = await this.embedInBatches(job, chunking.chunks);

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
      if (chunking.chunks.length > 0) {
        await this.withRetry(
          () =>
            this.deps.vectorStore.ensureCollection(
              this.deps.embeddingDimensions,
            ),
          isTransientDependencyError,
        );
        const points = chunking.chunks.map((chunk, index) => ({
          id: chunk.pointId,
          vector: vectors[index] ?? [],
          payload: chunkPayload(chunk),
        }));
        await this.withRetry(() => {
          this.assertStillIndexing(job);
          return this.deps.vectorStore.upsert(points);
        }, isTransientDependencyError);
      }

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
      const source = this.deps.sources.find(job.sourceId);
      if (!source) {
        throw new IndexingInvalidatedError();
      }
      const activeVersion = this.deps.documents
        .listVersions(job.documentId)
        .find(
          (candidate) =>
            candidate.id !== job.versionId && candidate.state === "ACTIVE",
        );
      const decision = evaluateActivation({
        requiresReview: source.requiresReview,
        sectionCount: chunking.sectionCount,
        textLength: chunking.textLength,
        activeTextLength: activeVersion?.textLength ?? null,
        configuredAcademicYear: source.academicYear,
        detectedAcademicYear: detectAcademicYear(
          normalizedDocumentText(document),
        ),
      });
      const hasChunkerNoSections = chunking.warnings.some(
        (warning) => warning.code === "NO_SECTIONS",
      );
      const warnings = [
        ...chunking.warnings,
        ...decision.warnings.filter(
          (warning) => warning.code !== "NO_SECTIONS" || !hasChunkerNoSections,
        ),
      ];

      this.deps.documents.markReady(job.versionId);
      this.deps.documents.setWarnings(job.versionId, warnings);
      if (decision.activate) {
        this.deps.documents.activate(job.documentId, job.versionId);
      }

      this.deps.jobs.complete(job.id, this.deps.owner);
    } catch (error) {
      if (error instanceof IndexingInvalidatedError) {
        await this.deleteVersionBestEffort(job.versionId);
        return;
      }
      if (error instanceof LeaseLostError) {
        await this.cleanupAfterLeaseLoss(job);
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

  /** Aborts cleanly when the job or its INDEXING Version no longer exists. */
  private assertStillIndexing(job: IndexingJob): void {
    const currentJob = this.deps.jobs.find(job.id);
    const currentVersion = currentJob
      ? this.deps.documents.findVersion(job.versionId)
      : undefined;
    if (!currentJob || currentVersion?.state !== "INDEXING") {
      throw new IndexingInvalidatedError();
    }
  }

  /**
   * On lease loss, removes vectors only when deletion/archival invalidated the
   * job. A live INDEXING Version reclaimed by another owner is left untouched.
   */
  private async cleanupAfterLeaseLoss(job: IndexingJob): Promise<void> {
    let currentJob: IndexingJob | undefined;
    try {
      currentJob = this.deps.jobs.find(job.id);
    } catch {
      return;
    }
    if (currentJob) {
      let currentVersion: ReturnType<
        IndexingWorkerDependencies["documents"]["findVersion"]
      >;
      try {
        currentVersion = this.deps.documents.findVersion(job.versionId);
      } catch {
        return;
      }
      if (currentVersion?.state === "INDEXING") {
        return;
      }
    }
    await this.deleteVersionBestEffort(job.versionId);
  }

  private async deleteVersionBestEffort(versionId: string): Promise<void> {
    await this.deps.vectorStore.deleteVersion(versionId).catch(() => undefined);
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
    this.deps.jobs.release(job.id, this.deps.owner);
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

  private async embedInBatches(
    job: IndexingJob,
    chunks: readonly Chunk[],
  ): Promise<number[][]> {
    this.assertStillIndexing(job);
    const texts = chunks.map((chunk) => chunk.embeddingText);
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
