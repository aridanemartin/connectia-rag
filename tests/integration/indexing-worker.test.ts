import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SectionChunker } from "../../src/documents/section-chunker.js";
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
import {
  contentHashOf,
  normalizedDocumentText,
} from "../../src/sources/content-hash.js";
import { extractorFor } from "../../src/sources/extractors.js";
import type {
  ExtractedBlock,
  ExtractedDocument,
} from "../../src/sources/sources.types.js";
import { IndexingWorker } from "../../src/workers/indexing.worker.js";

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
  vi.restoreAllMocks();
  for (const database of openDatabases.splice(0)) {
    closeDatabase(database);
  }
});

function paragraph(
  text: string,
  links: ExtractedBlock["links"] = [],
): ExtractedBlock {
  return { kind: "paragraph", level: null, text, links };
}

function longText(label: string, academicYear = "2026-2027"): string {
  return `Curso académico ${academicYear}. ${label} ${"Información institucional detallada. ".repeat(6)}`;
}

const extractedDocument: ExtractedDocument = {
  title: "Normativa de matrícula",
  blocks: [
    { kind: "heading", level: 1, text: "Plazos", links: [] },
    paragraph(
      longText("El plazo de matrícula termina el 15 de julio de 2026."),
      [{ text: "formulario", url: "https://forms.gle/matricula" }],
    ),
  ],
};

function documentWithSections(count: number): ExtractedDocument {
  const blocks: ExtractedBlock[] = [];
  for (let index = 0; index < count; index += 1) {
    blocks.push(
      { kind: "heading", level: 1, text: `Sección ${index}`, links: [] },
      paragraph(longText(`Contenido ${index}.`)),
    );
  }
  return { title: "Documento por lotes", blocks };
}

function fixtureDocument(): ExtractedDocument {
  const html = readFileSync(
    fileURLToPath(
      new URL(
        "../../fixtures/sources/curso-ciberseguridad.html",
        import.meta.url,
      ),
    ),
    "utf-8",
  );
  return extractorFor("google_sites").extract(
    html,
    new URL("https://sites.google.com/ieselrincon.es/ciberseguridad/inicio"),
  );
}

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

function setup(
  overrides: {
    leaseMs?: number;
    embedBatchSize?: number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  } = {},
) {
  const database = openDatabase(":memory:");
  openDatabases.push(database);
  migrate(database);
  const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
  const documents = new DocumentRepository(database, clock);
  const jobs = new IndexingJobRepository(database, clock);
  const sources = new SourceRepository(database, clock);
  const models = fakeModels();
  const vectorStore = fakeVectorStore();
  const chunker = new SectionChunker();
  const worker = new IndexingWorker({
    jobs,
    documents,
    sources,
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
  options: {
    document?: ExtractedDocument;
    extractedJson?: string;
    requiresReview?: boolean;
    academicYear?: string;
    title?: string;
  } = {},
) {
  const slug = randomUUID();
  const document = options.document ?? extractedDocument;
  const source = ctx.sources.create({
    url: `https://sites.google.com/view/connectia/${slug}`,
    fetchUrl: `https://sites.google.com/view/connectia/${slug}`,
    kind: "google_sites",
    title: options.title ?? document.title,
    academicYear: options.academicYear ?? "2026-2027",
    audience: "externo",
    requiresReview: options.requiresReview ?? false,
  });
  const versionId = randomUUID();
  const contentHash = contentHashOf(document);
  const version = ctx.documents.createIndexingVersion({
    documentId: source.documentId,
    versionId,
    academicYear: source.academicYear,
    contentHash,
    textLength: normalizedDocumentText(document).length,
  });
  const job = ctx.jobs.enqueue({
    id: randomUUID(),
    documentId: source.documentId,
    versionId,
    sourceId: source.id,
    extractedJson: options.extractedJson ?? JSON.stringify(document),
  });
  return { job, source, documentId: source.documentId, versionId, version };
}

function upsertedPoints(ctx: ReturnType<typeof setup>) {
  const [points] = ctx.vectorStore.upsert.mock.calls[0] as [
    {
      id: string;
      vector: number[];
      payload: Record<string, unknown>;
    }[],
  ];
  return points;
}

describe("IndexingWorker", () => {
  it("indexes an extracted fixture by section and activates it", async () => {
    const ctx = setup();
    const document = fixtureDocument();
    const { job, documentId, versionId, version } = enqueueJob(ctx, {
      document,
      title: "Ciberseguridad",
    });
    const split = vi.spyOn(ctx.chunker, "split");
    const progress = vi.spyOn(ctx.jobs, "progress");

    expect(await ctx.worker.runOnce()).toBe("processed");

    expect(split).toHaveBeenCalledWith({
      documentId,
      versionId,
      documentTitle: "Ciberseguridad",
      academicYear: "2026-2027",
      contentHash: version.contentHash,
      document,
    });
    expect(progress.mock.calls.map((call) => [call[2], call[3]])).toEqual([
      ["chunking", 35],
      ["embedding", 55],
      ["storing", 85],
      ["finalizing", 95],
    ]);
    expect(ctx.jobs.find(job.id)).toMatchObject({
      status: "completed",
      stage: "completed",
      progress: 100,
      errorCode: null,
      errorMessage: null,
    });
    expect(ctx.documents.findVersion(versionId)?.state).toBe("ACTIVE");
    const points = upsertedPoints(ctx);
    expect(points.length).toBeGreaterThanOrEqual(3);
    for (const point of points) {
      expect(point.payload.section).toEqual(expect.any(String));
      expect(point.payload.section).not.toBe("");
      expect(point.payload.sectionPath).toEqual(expect.any(Array));
      expect(point.payload.links).toEqual(expect.any(Array));
      expect(point.payload).not.toHaveProperty("page");
      expect(point.payload).not.toHaveProperty("pointId");
      expect(point.payload).not.toHaveProperty("embeddingText");
    }
    expect(
      points.some((point) => (point.payload.links as unknown[]).length > 0),
    ).toBe(true);
  });

  it("embeds the title and section-prefixed text", async () => {
    const ctx = setup();
    const text = longText("Las fechas se publican en secretaría.").trim();
    const document: ExtractedDocument = {
      title: "Ciberseguridad",
      blocks: [
        {
          kind: "heading",
          level: 1,
          text: "Fechas importantes",
          links: [],
        },
        paragraph(text),
      ],
    };
    const { job } = enqueueJob(ctx, { document });

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    expect(ctx.models.embedDocuments).toHaveBeenCalledWith([
      `Ciberseguridad › Fechas importantes\n\n${text}`,
    ]);
    expect(upsertedPoints(ctx)[0]?.payload.text).toBe(text);
  });

  it("requiresReview leaves the version READY with REVIEW_REQUIRED", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx, { requiresReview: true });

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    const version = ctx.documents.findVersion(versionId);
    expect(version?.state).toBe("READY");
    expect(version?.warnings).toEqual([
      expect.objectContaining({ code: "REVIEW_REQUIRED" }),
    ]);
  });

  it("keeps READY and the previous ACTIVE version on academic year mismatch", async () => {
    const ctx = setup();
    const document: ExtractedDocument = {
      title: "Normativa futura",
      blocks: [
        { kind: "heading", level: 1, text: "Plazos", links: [] },
        paragraph(longText("Convocatoria futura.", "2027-2028")),
      ],
    };
    const { job, documentId, versionId } = enqueueJob(ctx, { document });
    const previousVersionId = randomUUID();
    ctx.documents.createIndexingVersion({
      documentId,
      versionId: previousVersionId,
      academicYear: "2026-2027",
      contentHash: "previous-content",
      textLength: normalizedDocumentText(document).length,
    });
    ctx.documents.markReady(previousVersionId);
    ctx.documents.activate(documentId, previousVersionId);

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    expect(ctx.documents.findVersion(versionId)).toMatchObject({
      state: "READY",
      warnings: [expect.objectContaining({ code: "ACADEMIC_YEAR_MISMATCH" })],
    });
    expect(ctx.documents.findVersion(previousVersionId)?.state).toBe("ACTIVE");
  });

  it("stores image-only warnings without blocking activation", async () => {
    const ctx = setup();
    const document: ExtractedDocument = {
      title: "Ciberseguridad",
      blocks: [
        {
          kind: "heading",
          level: 1,
          text: "Fechas importantes",
          links: [],
        },
        { kind: "image", level: null, text: "", links: [] },
        { kind: "image", level: null, text: "", links: [] },
        { kind: "heading", level: 1, text: "Horario", links: [] },
        paragraph(longText("El horario es de 8:00 a 14:00.")),
      ],
    };
    const { versionId } = enqueueJob(ctx, { document });

    await ctx.worker.runOnce();

    expect(ctx.documents.findVersion(versionId)).toMatchObject({
      state: "ACTIVE",
      warnings: [
        expect.objectContaining({
          code: "IMAGE_ONLY_SECTION",
          section: "Fechas importantes",
        }),
      ],
    });
  });

  it("skips empty upserts and leaves NO_SECTIONS READY with one warning", async () => {
    const ctx = setup();
    const document: ExtractedDocument = {
      title: "Sin secciones",
      blocks: [paragraph("Texto corrido sin encabezados.")],
    };
    const { job, versionId } = enqueueJob(ctx, { document });

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    expect(ctx.models.embedDocuments).not.toHaveBeenCalled();
    expect(ctx.vectorStore.upsert).not.toHaveBeenCalled();
    const version = ctx.documents.findVersion(versionId);
    expect(version?.state).toBe("READY");
    expect(version?.warnings.map((warning) => warning.code)).toEqual([
      "NO_SECTIONS",
    ]);
  });

  it("returns idle when there are no queued jobs", async () => {
    const ctx = setup();

    expect(await ctx.worker.runOnce()).toBe("idle");
  });

  it("fails malformed extracted JSON without exposing parser details", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx, {
      extractedJson: '{"blocks": "not a list"}',
    });

    expect(await ctx.worker.runOnce()).toBe("processed");

    expect(ctx.jobs.find(job.id)).toMatchObject({
      status: "failed",
      errorCode: "INDEXING_FAILED",
      errorMessage: "No se ha podido completar la indexación.",
    });
    expect(ctx.documents.findVersion(versionId)?.state).toBe("FAILED");
    expect(ctx.models.embedDocuments).not.toHaveBeenCalled();
    expect(ctx.vectorStore.upsert).not.toHaveBeenCalled();
  });

  it("fails safely when the vector store rejects a non-transient error", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx);
    ctx.vectorStore.upsert.mockRejectedValueOnce(
      new Error("connection details must not leak"),
    );

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)).toMatchObject({
      status: "failed",
      errorCode: "VECTOR_STORE_UNAVAILABLE",
    });
    expect(ctx.jobs.find(job.id)?.errorMessage).not.toContain(
      "connection details",
    );
    expect(ctx.vectorStore.deleteVersion).toHaveBeenCalledWith(versionId);
    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(1);
    expect(ctx.documents.findVersion(versionId)?.state).toBe("FAILED");
  });

  it("retries transient vector store failures and completes", async () => {
    const sleepCalls: number[] = [];
    const ctx = setup({
      sleep: vi.fn(async (ms: number) => {
        sleepCalls.push(ms);
      }),
    });
    const { job } = enqueueJob(ctx);
    let calls = 0;
    ctx.vectorStore.upsert.mockImplementation(async () => {
      calls += 1;
      if (calls < 3) {
        throw Object.assign(new Error("x"), { code: "ECONNRESET" });
      }
    });

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(3);
    expect(sleepCalls).toEqual([250, 500]);
  });

  it("fails after exhausting transient vector store retries", async () => {
    const sleepCalls: number[] = [];
    const ctx = setup({
      sleep: vi.fn(async (ms: number) => {
        sleepCalls.push(ms);
      }),
    });
    const { job } = enqueueJob(ctx);
    ctx.vectorStore.upsert.mockImplementation(async () => {
      throw Object.assign(new Error("x"), { code: "ECONNREFUSED" });
    });

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("failed");
    expect(ctx.jobs.find(job.id)?.errorCode).toBe("VECTOR_STORE_UNAVAILABLE");
    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(4);
    expect(sleepCalls).toEqual([250, 500, 1000]);
  });

  it("composes with recoverExpired so a reclaimed job completes", async () => {
    const ctx = setup();
    const { job } = enqueueJob(ctx);
    ctx.jobs.leaseNext("stale-owner", 10);
    ctx.clock.advance(11);
    expect(ctx.jobs.recoverExpired()).toBe(1);

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
  });

  it("does not delete vectors when the lease is merely reclaimed by another owner", async () => {
    const ctx = setup({ leaseMs: 1 });
    const { job } = enqueueJob(ctx);
    ctx.models.embedDocuments.mockImplementation(async (texts: string[]) => {
      ctx.clock.advance(1_000);
      const otherJobs = new IndexingJobRepository(ctx.database, ctx.clock);
      otherJobs.recoverExpired();
      otherJobs.leaseNext("other-owner", 60_000);
      return texts.map(() => [0.1, 0.2, 0.3]);
    });

    expect(await ctx.worker.runOnce()).toBe("processed");

    expect(ctx.jobs.find(job.id)).toMatchObject({
      status: "processing",
      leaseOwner: "other-owner",
    });
    expect(ctx.vectorStore.deleteVersion).not.toHaveBeenCalled();
  });

  it("aborts before upsert and cleans up when its Source is deleted", async () => {
    const ctx = setup();
    const { job, source, versionId } = enqueueJob(ctx);
    ctx.models.embedDocuments.mockImplementation(async (texts: string[]) => {
      ctx.documents.archiveDocumentVersions(source.documentId);
      ctx.sources.delete(source.id);
      return texts.map(() => [0.1, 0.2, 0.3]);
    });

    await ctx.worker.runOnce();

    expect(ctx.vectorStore.upsert).not.toHaveBeenCalled();
    expect(ctx.vectorStore.deleteVersion).toHaveBeenCalledWith(versionId);
    expect(ctx.documents.findVersion(versionId)?.state).toBe("ARCHIVED");
    expect(ctx.jobs.find(job.id)).toBeUndefined();
  });

  it("deletes orphaned vectors when deletion after upsert loses the finalizing lease", async () => {
    const ctx = setup();
    const { job, source, versionId } = enqueueJob(ctx);
    ctx.vectorStore.upsert.mockImplementation(async () => {
      ctx.documents.archiveDocumentVersions(source.documentId);
      ctx.sources.delete(source.id);
    });

    await ctx.worker.runOnce();

    expect(ctx.vectorStore.upsert).toHaveBeenCalledTimes(1);
    expect(ctx.vectorStore.deleteVersion).toHaveBeenCalledWith(versionId);
    expect(ctx.documents.findVersion(versionId)?.state).toBe("ARCHIVED");
    expect(ctx.jobs.find(job.id)).toBeUndefined();
  });

  it("still fails the job when best-effort markFailed throws", async () => {
    const ctx = setup();
    const { job } = enqueueJob(ctx, { extractedJson: "not json" });
    vi.spyOn(ctx.documents, "markFailed").mockImplementation(() => {
      throw new Error("already transitioned");
    });

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)).toMatchObject({
      status: "failed",
      errorCode: "INDEXING_FAILED",
    });
  });

  it("embeds section chunks in bounded batches", async () => {
    const ctx = setup({ embedBatchSize: 2 });
    const { job } = enqueueJob(ctx, { document: documentWithSections(7) });

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)?.status).toBe("completed");
    expect(ctx.models.embedDocuments).toHaveBeenCalledTimes(4);
    for (const [batch] of ctx.models.embedDocuments.mock.calls) {
      expect((batch as string[]).length).toBeLessThanOrEqual(2);
    }
  });

  it("fails with EMBEDDING_GENERATION_FAILED on a non-transient embedding error", async () => {
    const ctx = setup();
    const { job, versionId } = enqueueJob(ctx);
    ctx.models.embedDocuments.mockRejectedValueOnce(
      new Error("private embedding backend detail"),
    );

    await ctx.worker.runOnce();

    expect(ctx.jobs.find(job.id)).toMatchObject({
      status: "failed",
      errorCode: "EMBEDDING_GENERATION_FAILED",
    });
    expect(ctx.jobs.find(job.id)?.errorMessage).not.toContain(
      "private embedding backend",
    );
    expect(ctx.documents.findVersion(versionId)?.state).toBe("FAILED");
    expect(ctx.vectorStore.upsert).not.toHaveBeenCalled();
  });

  it("releases its lease on shutdown and a fresh worker can finish it", async () => {
    const ctx = setup();
    const { job } = enqueueJob(ctx);
    const controller = new AbortController();
    ctx.models.embedDocuments.mockImplementation(async (texts: string[]) => {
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

    ctx.models.embedDocuments.mockImplementation(async (texts: string[]) =>
      texts.map(() => [0.1, 0.2, 0.3]),
    );
    const secondWorker = new IndexingWorker({
      jobs: ctx.jobs,
      documents: ctx.documents,
      sources: ctx.sources,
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
});
