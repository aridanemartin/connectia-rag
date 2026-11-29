import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Chunk } from "../../src/documents/document.types.js";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../src/persistence/database.js";
import { migrate } from "../../src/persistence/migrate.js";
import { DocumentRepository } from "../../src/persistence/repositories/document.repository.js";
import { IndexingJobRepository } from "../../src/persistence/repositories/indexing-job.repository.js";
import { SourceRepository } from "../../src/persistence/repositories/source.repository.js";
import type { Clock } from "../../src/shared/clock.js";
import type { ExtractedDocument } from "../../src/sources/sources.types.js";
import { IndexingWorker } from "../../src/workers/indexing.worker.js";
import type { ExtractedDocumentChunkInput } from "../../src/workers/workers.types.js";

// Section chunking of extracted documents is wired in Task 9; until then
// these tests drive the worker's job/lease/embed/store logic through a fake
// chunker over the job's extracted document.

class MutableClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

const openDatabases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of openDatabases.splice(0)) {
    closeDatabase(database);
  }
});

const extractedDocument: ExtractedDocument = {
  title: "Normativa de matrícula",
  blocks: [
    { kind: "heading", level: 2, text: "Plazos", links: [] },
    {
      kind: "paragraph",
      level: null,
      text: "El plazo de matrícula termina el 15 de julio de 2026.",
      links: [],
    },
  ],
};

function fakeModels() {
  return {
    embedDocuments: vi.fn(async (texts: string[]) =>
      texts.map(() => [0.1, 0.2, 0.3]),
    ),
  };
}

function fakeVectorStore() {
  return {
    ensureCollection: vi.fn().mockResolvedValue(undefined),
    upsert: vi.fn().mockResolvedValue(undefined),
    deleteVersion: vi.fn().mockResolvedValue(undefined),
  };
}

/** One chunk per non-heading block, repeated `copies` times. */
function fakeChunker(copies = 1) {
  return {
    split: vi.fn(async (input: ExtractedDocumentChunkInput) => {
      const texts = input.document.blocks
        .filter((block) => block.kind !== "heading")
        .flatMap((block) => Array.from({ length: copies }, () => block.text));
      return texts.map(
        (text, chunkIndex): Chunk => ({
          pointId: randomUUID(),
          documentId: input.documentId,
          versionId: input.versionId,
          documentTitle: input.documentTitle,
          academicYear: input.academicYear,
          page: 1,
          section: "Plazos",
          chunkIndex,
          contentHash: `hash-${chunkIndex}`,
          text,
        }),
      );
    }),
  };
}

interface SetupOverrides {
  leaseMs?: number;
  embedBatchSize?: number;
  chunkCopies?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function setup(overrides: SetupOverrides = {}) {
  const database = openDatabase(":memory:");
  openDatabases.push(database);
  migrate(database);
  const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
  const documents = new DocumentRepository(database, clock);
  const jobs = new IndexingJobRepository(database, clock);
  const sources = new SourceRepository(database, clock);
  const models = fakeModels();
  const vectorStore = fakeVectorStore();
  const chunker = fakeChunker(overrides.chunkCopies);
  const worker = new IndexingWorker({
    jobs,
    documents,
    chunker,
    models,
    vectorStore,
    clock,
    owner: "worker-1",
    leaseMs: overrides.leaseMs ?? 60_000,
    embedBatchSize: overrides.embedBatchSize ?? 16,
    pollIntervalMs: 1_000,
    embeddingDimensions: 3,
    sleep: overrides.sleep,
  });
  return {
    database,
    clock,
    documents,
    jobs,
    sources,
    chunker,
    models,
    vectorStore,
    worker,
  };
}

function enqueueJob(
  ctx: ReturnType<typeof setup>,
  extractedJson = JSON.stringify(extractedDocument),
) {
  const slug = randomUUID();
  const source = ctx.sources.create({
    url: `https://sites.google.com/view/connectia/${slug}`,
    fetchUrl: `https://sites.google.com/view/connectia/${slug}`,
    kind: "google_sites",
    title: "Normativa de matrícula",
    academicYear: "2026-2027",
    audience: "externo",
    requiresReview: false,
  });
  const versionId = randomUUID();
  ctx.documents.createIndexingVersion({
    documentId: source.documentId,
    versionId,
    academicYear: source.academicYear,
    contentHash: `content-${versionId}`,
    textLength: 52,
  });
  const job = ctx.jobs.enqueue({
    id: randomUUID(),
    documentId: source.documentId,
    versionId,
    sourceId: source.id,
    extractedJson,
  });
  return { job, documentId: source.documentId, versionId };
}

describe("IndexingWorker", () => {
  it("processes a queued job end-to-end and stores the expected vector points", async () => {
    const ctx = setup();
    const { job, documentId, versionId } = enqueueJob(ctx);

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    expect(ctx.chunker.split).toHaveBeenCalledWith({
      documentId,
      versionId,
      documentTitle: "Normativa de matrícula",
      academicYear: "2026-2027",
      document: extractedDocument,
    });
    const finalJob = ctx.jobs.find(job.id);
    expect(finalJob).toMatchObject({
      status: "completed",
      stage: "completed",
      progress: 100,
      errorCode: null,
      errorMessage: null,
    });
    expect(finalJob?.completedAt).not.toBeNull();
    expect(ctx.documents.findVersion(versionId)?.state).toBe("READY");
    const expectedChunks = (await ctx.chunker.split.mock.results[0]
      ?.value) as Chunk[];
    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(1);
    const [points] = ctx.vectorStore.upsert.mock.calls[0] as [
      { id: string; vector: number[]; payload: Record<string, unknown> }[],
    ];
    expect(points).toHaveLength(expectedChunks.length);
    expectedChunks.forEach((chunk, index) => {
      expect(points[index]?.id).toBe(chunk.pointId);
      expect(points[index]?.payload.text).toBe(chunk.text);
      expect(points[index]?.payload.section).toBe(chunk.section);
    });
  });

  it("returns idle when there are no queued jobs", async () => {
    const ctx = setup();

    expect(await ctx.worker.runOnce()).toBe("idle");
  });

  it("fails a job with a malformed extracted document with a safe code and marks the version FAILED", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx, '{"blocks": "not a list"}');

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    const finalJob = ctx.jobs.find(job.id);
    expect(finalJob?.status).toBe("failed");
    expect(finalJob?.errorCode).toBe("INDEXING_FAILED");
    expect(finalJob?.errorMessage).toBe(
      "No se ha podido completar la indexación.",
    );
    expect(ctx.documents.findVersion(versionId)?.state).toBe("FAILED");
    expect(ctx.chunker.split).not.toHaveBeenCalled();
    expect(ctx.models.embedDocuments).not.toHaveBeenCalled();
    expect(ctx.vectorStore.upsert).not.toHaveBeenCalled();
  });

  it("fails the job with a safe code when the vector store rejects a non-transient error", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx);
    ctx.vectorStore.upsert.mockRejectedValueOnce(
      new Error("connection details must not leak"),
    );

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    const finalJob = ctx.jobs.find(job.id);
    expect(finalJob?.status).toBe("failed");
    expect(finalJob?.errorCode).toBe("VECTOR_STORE_UNAVAILABLE");
    expect(finalJob?.errorMessage).not.toContain("connection details");
    expect(ctx.vectorStore.deleteVersion).toHaveBeenCalledWith(versionId);
    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(1);
    expect(ctx.documents.findVersion(versionId)?.state).toBe("FAILED");
  });

  it("retries a transient vector store failure and completes on the third attempt", async () => {
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });
    const ctx = setup({ sleep });
    const { job } = enqueueJob(ctx);
    let calls = 0;
    ctx.vectorStore.upsert.mockImplementation(async () => {
      calls += 1;
      if (calls < 3) {
        throw Object.assign(new Error("x"), { code: "ECONNRESET" });
      }
    });

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(3);
    expect(sleepCalls).toEqual([250, 500]);
  });

  it("fails after exhausting the retry budget for a transient vector store failure", async () => {
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });
    const ctx = setup({ sleep });
    const { job } = enqueueJob(ctx);
    ctx.vectorStore.upsert.mockImplementation(async () => {
      throw Object.assign(new Error("x"), { code: "ECONNREFUSED" });
    });

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    const finalJob = ctx.jobs.find(job.id);
    expect(finalJob?.status).toBe("failed");
    expect(finalJob?.errorCode).toBe("VECTOR_STORE_UNAVAILABLE");
    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(4);
    expect(sleepCalls).toEqual([250, 500, 1000]);
  });

  it("composes with recoverExpired so a reclaimed job completes under a new owner", async () => {
    const ctx = setup();
    const { job } = enqueueJob(ctx);
    ctx.jobs.leaseNext("stale-owner", 10);
    ctx.clock.advance(11);
    expect(ctx.jobs.recoverExpired()).toBe(1);
    expect(ctx.jobs.find(job.id)?.status).toBe("queued");

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
  });

  it("does not crash or touch the job when its lease is lost mid-processing", async () => {
    const ctx = setup({ leaseMs: 1 });
    const { job } = enqueueJob(ctx);
    ctx.models.embedDocuments.mockImplementation(async (texts: string[]) => {
      ctx.clock.advance(1_000);
      const otherJobs = new IndexingJobRepository(ctx.database, ctx.clock);
      otherJobs.recoverExpired();
      otherJobs.leaseNext("other-owner", 60_000);
      return texts.map(() => [0.1, 0.2, 0.3]);
    });

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    const finalJob = ctx.jobs.find(job.id);
    expect(finalJob?.status).toBe("processing");
    expect(finalJob?.leaseOwner).toBe("other-owner");
  });

  it("still fails the job when the best-effort markFailed itself throws", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx, "not json");
    ctx.documents.markReady(versionId);

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    const finalJob = ctx.jobs.find(job.id);
    expect(finalJob?.status).toBe("failed");
    expect(finalJob?.errorCode).toBe("INDEXING_FAILED");
  });

  it("embeds in bounded batches not exceeding the configured size", async () => {
    const ctx = setup({ embedBatchSize: 2, chunkCopies: 7 });
    const { job } = enqueueJob(ctx);

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    expect(ctx.models.embedDocuments).toHaveBeenCalledTimes(4);
    for (const [batch] of ctx.models.embedDocuments.mock.calls) {
      expect((batch as string[]).length).toBeLessThanOrEqual(2);
    }
  });

  it("fails with EMBEDDING_GENERATION_FAILED when a non-transient error occurs during embedding", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx);
    ctx.models.embedDocuments.mockRejectedValueOnce(
      new Error("private embedding backend detail"),
    );

    const outcome = await ctx.worker.runOnce();

    expect(outcome).toBe("processed");
    const finalJob = ctx.jobs.find(job.id);
    expect(finalJob?.status).toBe("failed");
    expect(finalJob?.errorCode).toBe("EMBEDDING_GENERATION_FAILED");
    expect(finalJob?.errorMessage).not.toContain("private embedding backend");
    expect(ctx.documents.findVersion(versionId)?.state).toBe("FAILED");
    expect(ctx.vectorStore.upsert).not.toHaveBeenCalled();
    expect(ctx.models.embedDocuments).toHaveBeenCalledTimes(1);
  });

  it("releases the job's lease instead of abandoning it when asked to stop mid-processing", async () => {
    const ctx = setup();
    const { job } = enqueueJob(ctx);
    const controller = new AbortController();
    ctx.models.embedDocuments.mockImplementation(async (texts: string[]) => {
      // Simulate shutdown being requested while embedding is in flight; the
      // worker must finish this call naturally, then notice the abort at
      // the next stage boundary (before storing) and release the lease
      // instead of continuing or abandoning the job.
      controller.abort();
      return texts.map(() => [0.1, 0.2, 0.3]);
    });

    await ctx.worker.start(controller.signal);

    expect(ctx.jobs.find(job.id)).toMatchObject({
      status: "queued",
      stage: "queued",
      progress: 0,
      leaseOwner: null,
      leaseUntil: null,
    });
    expect(ctx.vectorStore.upsert).not.toHaveBeenCalled();

    // The released job keeps its extracted document, so a fresh worker
    // (simulating the next process) can pick it up and complete it.
    ctx.models.embedDocuments.mockReset();
    ctx.models.embedDocuments.mockImplementation(async (texts: string[]) =>
      texts.map(() => [0.1, 0.2, 0.3]),
    );
    const secondWorker = new IndexingWorker({
      jobs: ctx.jobs,
      documents: ctx.documents,
      chunker: ctx.chunker,
      models: ctx.models,
      vectorStore: ctx.vectorStore,
      clock: ctx.clock,
      owner: "worker-2",
      leaseMs: 60_000,
      embedBatchSize: 16,
      pollIntervalMs: 1_000,
      embeddingDimensions: 3,
    });

    expect(await secondWorker.runOnce()).toBe("processed");
    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
  });

  it.todo(
    "indexes an extracted fixture by section and activates it (Task 9: SectionChunker in the worker)",
  );
});
