import { randomUUID } from "node:crypto";
import pino from "pino";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/api/app.js";
import { loadConfig } from "../../src/config/env.js";
import { DocumentRepository } from "../../src/documents/document.repository.js";
import { LifecycleService } from "../../src/documents/lifecycle.service.js";
import { GenerationGate } from "../../src/infra/models/generation-gate.js";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../src/infra/persistence/database.js";
import { migrate } from "../../src/infra/persistence/migrate.js";
import type { SearchHit } from "../../src/infra/vector-store/vector-store.types.js";
import { QuestionService } from "../../src/questions/question.service.js";
import type { Clock } from "../../src/shared/shared.types.js";
import { SourceRepository } from "../../src/sources/source.repository.js";
import type {
  ExtractedLink,
  NewSource,
} from "../../src/sources/sources.types.js";
import { consumerTokenEnv } from "../support/consumer-tokens.js";
import { generation } from "../support/model-generation.js";

const AUTH_TOKEN = "test-auth-token-with-at-least-32-characters";
const ADMIN_AUTH_TOKEN = "test-admin-token-with-at-least-32-characters";

class MutableClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }
}

function indexingVersion(documentId = randomUUID(), versionId = randomUUID()) {
  return {
    documentId,
    versionId,
    title: "Horario escolar",
    academicYear: "2026-2027",
    description: "Horario del curso",
    contentHash: `content-${versionId}`,
  };
}

function fakeModel() {
  return {
    embedQuery: vi.fn(async () => [0.1, 0.2, 0.3]),
    decide: vi.fn(async () =>
      generation({
        status: "found",
        answer: "El horario es de 9:00 a 14:00.",
        citedChunkIds: ["chunk-1"],
      }),
    ),
    condense: vi.fn(async () =>
      generation({ question: "¿Cuál es el horario del curso de Python?" }),
    ),
    embedDocuments: vi.fn(async () => []),
    health: vi.fn(async () => ({
      ollama: true,
      chat: true,
      embeddings: true,
      dimensions: 3,
    })),
  };
}

function fakeVectorStore() {
  return {
    search: vi.fn(
      async (
        _vector: number[],
        _allowedVersionIds: string[],
      ): Promise<SearchHit[]> => [
        {
          id: "chunk-1",
          score: 0.85,
          payload: {
            documentId: randomUUID(),
            versionId: randomUUID(),
            documentTitle: "Horario escolar",
            academicYear: "2026-2027",
            sectionPath: ["Horario"],
            section: "Horario",
            chunkIndex: 0,
            contentHash: "hash",
            text: "El horario escolar es de 9:00 a 14:00 de lunes a viernes.",
            links: [],
          },
        },
      ],
    ),
    ensureCollection: vi.fn(async () => {}),
    upsert: vi.fn(async () => {}),
    listVersion: vi.fn(async () => []),
    deleteVersion: vi.fn(async () => {}),
    health: vi.fn(async () => ({
      qdrant: true,
      collection: true,
      dimensions: 3,
    })),
  };
}

function testConfig() {
  return loadConfig({
    ...consumerTokenEnv(AUTH_TOKEN),
    ADMIN_AUTH_TOKEN,
    DATABASE_PATH: ":memory:",
  });
}

interface Context {
  database: DatabaseConnection;
  lifecycle: LifecycleService;
  model: ReturnType<typeof fakeModel>;
  vectorStore: ReturnType<typeof fakeVectorStore>;
  app: ReturnType<typeof createApp>;
  documents: DocumentRepository;
  sources: SourceRepository;
  clock: MutableClock;
}

function createTestContext(): Context {
  const database = openDatabase(":memory:");
  migrate(database);
  const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
  const documents = new DocumentRepository(database, clock);
  const sources = new SourceRepository(database, clock);
  const lifecycle = new LifecycleService(documents, sources);
  const model = fakeModel();
  const vectorStore = fakeVectorStore();
  const gate = new GenerationGate({
    concurrency: 2,
    maxQueued: 20,
    timeoutMs: 1000,
  });
  const questionService = new QuestionService({
    model,
    vectorStore,
    gate,
    topK: 6,
    scoreThreshold: 0.35,
    sources,
    clock,
  });
  const app = createApp({
    config: testConfig(),
    logger: pino({ level: "silent" }),
    lifecycle,
    questionService,
    admin: {
      sources,
      documents,
      vectorStore,
      sourceChecks: { check: vi.fn() },
      database,
      allowedHosts: [],
      onSourceChanged: vi.fn(),
    },
  });
  return {
    database,
    lifecycle,
    model,
    vectorStore,
    app,
    documents,
    sources,
    clock,
  };
}

function createSourceVersion(
  context: Context,
  options: {
    active?: boolean;
    source?: Partial<NewSource>;
    checkedAt?: string;
  } = {},
) {
  const slug = randomUUID();
  const source = context.sources.create({
    url: `https://sites.google.com/view/connectia/${slug}`,
    fetchUrl: `https://sites.google.com/view/connectia/${slug}`,
    kind: "google_sites",
    title: "Horario escolar",
    academicYear: "2026-2027",
    audience: "guest",
    requiresReview: false,
    ...options.source,
  });
  const versionId = randomUUID();
  context.documents.createIndexingVersion({
    documentId: source.documentId,
    versionId,
    academicYear: source.academicYear,
    contentHash: `content-${versionId}`,
    textLength: 120,
  });
  context.documents.markReady(versionId);
  if (options.active ?? true) {
    context.lifecycle.activate(source.documentId, versionId);
  }
  context.sources.recordSuccess(
    source.id,
    options.checkedAt ?? "2026-11-29T09:30:00.000Z",
  );
  return { source, versionId };
}

function mockRetrievedChunk(
  context: Context,
  version: ReturnType<typeof createSourceVersion>,
  links: ExtractedLink[] = [],
) {
  context.vectorStore.search.mockResolvedValue([
    {
      id: "chunk-1",
      score: 0.85,
      payload: {
        documentId: version.source.documentId,
        versionId: version.versionId,
        documentTitle: version.source.title,
        academicYear: version.source.academicYear,
        sectionPath: ["Horario"],
        section: "Horario",
        chunkIndex: 0,
        contentHash: "hash",
        text: "El horario escolar es de 9:00 a 14:00 de lunes a viernes.",
        links,
      },
    },
  ]);
}

function closeContext(context: Context): void {
  closeDatabase(context.database);
}

describe("POST /api/v1/questions", () => {
  it("returns the rich canonical citation contract", async () => {
    const context = createTestContext();
    try {
      const sourceUrl =
        "https://docs.google.com/document/d/horario/edit?tab=t.0";
      const checkedAt = "2026-11-29T09:30:00.000Z";
      const links = [{ text: "formulario", url: "https://forms.gle/horario" }];
      const version = createSourceVersion(context, {
        source: {
          url: sourceUrl,
          fetchUrl:
            "https://docs.google.com/document/d/horario/export?format=html",
          kind: "google_doc",
        },
        checkedAt,
      });
      mockRetrievedChunk(context, version, links);

      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "¿Cuál es el horario?" });

      expect(response.status).toBe(200);
      expect(response.body.status).toBe("found");
      expect(response.body.answer).toBe("El horario es de 9:00 a 14:00.");
      expect(response.body.citations).toEqual([
        {
          documentId: version.source.documentId,
          versionId: version.versionId,
          documentTitle: "Horario escolar",
          sectionPath: ["Horario"],
          section: "Horario",
          academicYear: "2026-2027",
          excerpt: "El horario escolar es de 9:00 a 14:00 de lunes a viernes.",
          sourceUrl,
          links,
          checkedAt,
        },
      ]);
      expect(response.body.citations[0]).not.toHaveProperty("page");
      expect(response.body.requestId).toBe(response.headers["x-request-id"]);
    } finally {
      closeContext(context);
    }
  });

  it("uses guest as the default audience for the actual version filter", async () => {
    const context = createTestContext();
    try {
      const guest = createSourceVersion(context);
      createSourceVersion(context, { source: { audience: "teacher" } });
      context.vectorStore.search.mockResolvedValueOnce([]);

      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "Pregunta" });

      expect(response.status).toBe(200);
      expect(context.vectorStore.search.mock.calls[0]?.[1]).toEqual([
        guest.versionId,
      ]);
    } finally {
      closeContext(context);
    }
  });

  it("does not retrieve teacher sources for a guest question", async () => {
    const context = createTestContext();
    try {
      const guest = createSourceVersion(context);
      const teacher = createSourceVersion(context, {
        source: { audience: "teacher" },
      });
      context.vectorStore.search.mockResolvedValueOnce([]);

      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "Pregunta", audience: "guest" });

      expect(response.status).toBe(200);
      const allowedVersionIds = context.vectorStore.search.mock.calls[0]?.[1];
      expect(allowedVersionIds).toEqual([guest.versionId]);
      expect(allowedVersionIds).not.toContain(teacher.versionId);
    } finally {
      closeContext(context);
    }
  });

  it("rewrites a follow-up sent with history before searching", async () => {
    const context = createTestContext();
    try {
      context.vectorStore.search.mockResolvedValueOnce([]);
      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({
          question: "¿Y su horario?",
          history: [
            {
              question: "¿Cuánto dura el curso de Python?",
              answer: "Dura 600 horas.",
            },
            { question: "¿Hay plazas?", answer: null },
          ],
        });

      expect(response.status).toBe(200);
      expect(context.model.condense).toHaveBeenCalledOnce();
      expect(context.model.embedQuery).toHaveBeenCalledWith(
        "¿Cuál es el horario del curso de Python?",
      );
    } finally {
      closeContext(context);
    }
  });

  it.each([
    ["more than 10 turns", Array(11).fill({ question: "P", answer: "R" })],
    ["an empty question", [{ question: " ", answer: "R" }]],
    [
      "an answer over 4000 characters",
      [{ question: "P", answer: "a".repeat(4001) }],
    ],
    ["an unknown field", [{ question: "P", answer: "R", role: "system" }]],
  ])(
    "rejects a history with %s as QUESTION_HISTORY_INVALID",
    async (_, history) => {
      const context = createTestContext();
      try {
        const response = await request(context.app)
          .post("/api/v1/questions")
          .set("Authorization", `Bearer ${AUTH_TOKEN}`)
          .send({ question: "¿Y su horario?", history });

        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe("QUESTION_HISTORY_INVALID");
        expect(context.model.condense).not.toHaveBeenCalled();
      } finally {
        closeContext(context);
      }
    },
  );

  it("rejects an invalid audience with QUESTION_INVALID", async () => {
    const context = createTestContext();
    try {
      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "Pregunta", audience: " administrador " });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("QUESTION_INVALID");
      expect(context.vectorStore.search).not.toHaveBeenCalled();
    } finally {
      closeContext(context);
    }
  });

  it("returns 502 when both the response and repair contain URLs", async () => {
    const context = createTestContext();
    try {
      const version = createSourceVersion(context);
      mockRetrievedChunk(context, version);
      context.model.decide
        .mockResolvedValueOnce(
          generation({
            status: "found",
            answer: "Consulta https://example.com/primero",
            citedChunkIds: ["chunk-1"],
          }),
        )
        .mockResolvedValueOnce(
          generation({
            status: "found",
            answer: "Consulta https://example.com/segundo",
            citedChunkIds: ["chunk-1"],
          }),
        );

      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "Pregunta" });

      expect(response.status).toBe(502);
      expect(response.body.error.code).toBe("MODEL_OUTPUT_INVALID");
      expect(context.model.decide).toHaveBeenCalledTimes(2);
    } finally {
      closeContext(context);
    }
  });

  it("describes audience and the complete citation contract in OpenAPI", async () => {
    const context = createTestContext();
    try {
      const response = await request(context.app)
        .get("/openapi.json")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`);

      expect(response.body).toMatchObject({ openapi: "3.1.0" });
      const questionPath = response.body.paths["/api/v1/questions"].post;
      expect(
        questionPath.requestBody.content["application/json"].schema.$ref,
      ).toBe("#/components/schemas/QuestionRequest");
      const requestSchema = response.body.components.schemas.QuestionRequest;
      expect(requestSchema).toMatchObject({
        additionalProperties: false,
        required: ["question"],
        properties: {
          question: { type: "string" },
          audience: {
            enum: ["guest", "teacher"],
            default: "guest",
          },
        },
      });
      const citationSchema = response.body.components.schemas.Citation;
      expect(citationSchema.required.sort()).toEqual(
        [
          "documentId",
          "versionId",
          "documentTitle",
          "section",
          "sectionPath",
          "academicYear",
          "excerpt",
          "sourceUrl",
          "links",
          "checkedAt",
        ].sort(),
      );
      expect(citationSchema.properties.page).toBeUndefined();
      expect(citationSchema.properties.sourceUrl).toMatchObject({
        type: "string",
      });
      expect(citationSchema.properties.links).toMatchObject({ type: "array" });
      expect(citationSchema.properties.checkedAt).toMatchObject({
        type: "string",
      });
    } finally {
      closeContext(context);
    }
  });

  it("rejects documentIds on the canonical public question route", async () => {
    const context = createTestContext();
    try {
      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "Pregunta", documentIds: [randomUUID()] });

      expect(response.status).toBe(400);
    } finally {
      closeContext(context);
    }
  });

  it("returns not_found when retrieval is empty", async () => {
    const context = createTestContext();
    try {
      context.vectorStore.search.mockResolvedValueOnce([]);

      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "¿Cuál es el comedor?" });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        status: "not_found",
        answer: null,
        citations: [],
      });
    } finally {
      closeContext(context);
    }
  });

  it("requires authentication", async () => {
    const context = createTestContext();
    try {
      const response = await request(context.app)
        .post("/api/v1/questions")
        .send({ question: "Pregunta" });

      expect(response.status).toBe(401);
    } finally {
      closeContext(context);
    }
  });

  it("maps queue saturation to 429 with Retry-After", async () => {
    const context = createTestContext();
    try {
      const version = indexingVersion();
      context.documents.upsertIndexing(version);
      context.documents.markReady(version.versionId);
      context.lifecycle.activate(version.documentId, version.versionId);

      // Reject the gate.run call with saturation
      const gate = new GenerationGate({
        concurrency: 1,
        maxQueued: 0,
        timeoutMs: 1000,
      });
      // Fill the gate to force saturation
      void gate.run(() => new Promise(() => undefined));
      const saturatedService = new QuestionService({
        model: context.model,
        vectorStore: context.vectorStore,
        gate,
        topK: 6,
        scoreThreshold: 0.35,
        sources: context.sources,
        clock: context.clock,
      });
      const saturatedApp = createApp({
        config: testConfig(),
        logger: pino({ level: "silent" }),
        lifecycle: context.lifecycle,
        questionService: saturatedService,
      });

      const response = await request(saturatedApp)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "¿Cuál es el horario?" });

      expect(response.status).toBe(429);
      expect(response.body.error.code).toBe("QUEUE_SATURATED");
      expect(response.headers["retry-after"]).toBe("1");
    } finally {
      closeContext(context);
    }
  });

  it("rejects malformed question bodies", async () => {
    const context = createTestContext();
    try {
      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "" });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("QUESTION_INVALID");
    } finally {
      closeContext(context);
    }
  });
});

describe("POST /api/v1/admin/versions/:versionId/preview", () => {
  it("previews a READY candidate with other active documents", async () => {
    const context = createTestContext();
    try {
      const candidate = createSourceVersion(context, { active: false });
      const other = createSourceVersion(context);
      mockRetrievedChunk(context, candidate);

      const response = await request(context.app)
        .post(`/api/v1/admin/versions/${candidate.versionId}/preview`)
        .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
        .send({ question: "¿Cuál es el horario?" });

      expect(response.status).toBe(200);
      expect(response.body.status).toBe("found");
      // The preview version set must include the candidate and the other
      // active version
      expect(context.vectorStore.search).toHaveBeenCalled();
      const searchCall = context.vectorStore.search.mock.calls[0] as [
        number[],
        string[],
      ];
      expect(searchCall[1]).toContain(candidate.versionId);
      expect(searchCall[1]).toContain(other.versionId);
    } finally {
      closeContext(context);
    }
  });

  it("rejects preview of a non-READY/non-ACTIVE target", async () => {
    const context = createTestContext();
    try {
      const version = indexingVersion();
      context.documents.upsertIndexing(version);

      const response = await request(context.app)
        .post(`/api/v1/admin/versions/${version.versionId}/preview`)
        .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
        .send({ question: "¿Cuál es el horario?" });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("VERSION_NOT_PREVIEWABLE");
    } finally {
      closeContext(context);
    }
  });

  it("returns 404 for a non-existent preview version", async () => {
    const context = createTestContext();
    try {
      const response = await request(context.app)
        .post(`/api/v1/admin/versions/${randomUUID()}/preview`)
        .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
        .send({ question: "¿Cuál es el horario?" });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("VERSION_NOT_FOUND");
    } finally {
      closeContext(context);
    }
  });

  it("maps malformed JSON bodies to 400 BODY_INVALID", async () => {
    const context = createTestContext();
    try {
      const response = await request(context.app)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .set("Content-Type", "application/json")
        .send('{"question": "oops');

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("BODY_INVALID");
    } finally {
      closeContext(context);
    }
  });

  it("maps queue timeout to 503 QUESTION_QUEUE_TIMEOUT", async () => {
    const context = createTestContext();
    try {
      const version = indexingVersion();
      context.documents.upsertIndexing(version);
      context.documents.markReady(version.versionId);
      context.lifecycle.activate(version.documentId, version.versionId);

      const timingOutService = new QuestionService({
        model: context.model,
        vectorStore: context.vectorStore,
        gate: {
          run: () =>
            Promise.reject(
              Object.assign(new Error("timeout"), {
                code: "QUEUE_TIMEOUT",
              }),
            ),
        },
        topK: 6,
        scoreThreshold: 0.35,
        sources: context.sources,
        clock: context.clock,
      });
      const timingOutApp = createApp({
        config: testConfig(),
        logger: pino({ level: "silent" }),
        lifecycle: context.lifecycle,
        questionService: timingOutService,
      });

      const response = await request(timingOutApp)
        .post("/api/v1/questions")
        .set("Authorization", `Bearer ${AUTH_TOKEN}`)
        .send({ question: "¿Cuál es el horario?" });

      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe("QUESTION_QUEUE_TIMEOUT");
    } finally {
      closeContext(context);
    }
  });
});
