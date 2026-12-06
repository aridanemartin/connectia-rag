import { describe, expect, it, vi } from "vitest";
import type { GroundedPrompt } from "../../../src/infra/models/models.types.js";
import type { SearchHit } from "../../../src/infra/vector-store/vector-store.types.js";
import { QuestionService } from "../../../src/questions/question.service.js";
import type { Clock } from "../../../src/shared/shared.types.js";

function fakeModel() {
  return {
    embedQuery: vi.fn(async () => [0.1, 0.2, 0.3]),
    decide: vi.fn(async (_input: GroundedPrompt) => ({
      status: "found",
      answer: "El plazo es el 15 de julio.",
      citedChunkIds: ["chunk-1"],
    })),
    embedDocuments: vi.fn(async () => []),
    health: vi.fn(async () => ({
      ollama: true,
      chat: true,
      embeddings: true,
      dimensions: 3,
    })),
  };
}

function fakeSources() {
  return {
    citationContext: vi.fn(
      (versionIds: readonly string[]) =>
        new Map(
          versionIds.map((versionId) => [
            versionId,
            {
              sourceUrl: `https://sources.example/${versionId}`,
              checkedAt: "2026-11-29T09:30:00.000Z",
            },
          ]),
        ),
    ),
  };
}

const fixedClock: Clock = {
  now: () => new Date("2026-11-29T23:30:00.000Z"),
};

function fakeVectorStore(hits: SearchHit[] = []) {
  return {
    search: vi.fn(async () => hits),
    ensureCollection: vi.fn(async () => {}),
    upsert: vi.fn(async () => {}),
    deleteVersion: vi.fn(async () => {}),
    health: vi.fn(async () => ({
      qdrant: true,
      collection: true,
      dimensions: 3,
    })),
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeGate(): {
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  stats: () => { active: number; queued: number; capacity: number };
  _mock: ReturnType<typeof vi.fn>;
} {
  const mock = vi.fn(async (fn: () => Promise<any>) => fn());
  return {
    run: mock as any,
    stats: () => ({ active: 0, queued: 0, capacity: 2 }),
    _mock: mock,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function makeHit(id: string, overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    id,
    score: 0.8,
    payload: {
      documentId: "doc-1",
      versionId: "v1",
      documentTitle: "Normativa de matrícula",
      academicYear: "2026-2027",
      sectionPath: ["Matrícula", "Plazos"],
      section: "Plazos",
      chunkIndex: 0,
      contentHash: "hash-1",
      text: "El plazo de matrícula termina el 15 de julio de 2026.",
      links: [{ text: "formulario", url: "https://forms.gle/matricula" }],
      ...overrides,
    },
    ...overrides,
  };
}

describe("QuestionService", () => {
  it("returns not_found without chat generation when retrieval is empty", async () => {
    const model = fakeModel();
    const vectorStore = fakeVectorStore([]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("¿Cuál es el plazo?", ["v1"]);

    expect(result).toEqual({
      status: "not_found",
      answer: null,
      citations: [],
    });
    expect(model.embedQuery).toHaveBeenCalledWith("¿Cuál es el plazo?");
    expect(model.decide).not.toHaveBeenCalled();
  });

  it("passes context to the model and returns found with citations", async () => {
    const hit = makeHit("chunk-1");
    const model = fakeModel();
    const vectorStore = fakeVectorStore([hit]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("¿Cuál es el plazo?", ["v1"]);

    expect(result.status).toBe("found");
    expect(result.answer).toBe("El plazo es el 15 de julio.");
    expect(result.citations).toEqual([
      {
        documentId: "doc-1",
        versionId: "v1",
        documentTitle: "Normativa de matrícula",
        sectionPath: ["Matrícula", "Plazos"],
        section: "Plazos",
        academicYear: "2026-2027",
        excerpt: hit.payload.text,
        sourceUrl: "https://sources.example/v1",
        links: [{ text: "formulario", url: "https://forms.gle/matricula" }],
        checkedAt: "2026-11-29T09:30:00.000Z",
      },
    ]);
    expect(model.decide).toHaveBeenCalled();
    const modelInput = model.decide.mock.calls[0]?.[0];
    if (!modelInput) throw new Error("The model was not called");
    expect(modelInput.context[0]).toEqual({
      chunkId: "chunk-1",
      text: hit.payload.text,
      documentTitle: "Normativa de matrícula",
      section: "Plazos",
    });
    expect(modelInput.context[0]).not.toHaveProperty("page");
  });

  it("returns not_found when the model says not_found", async () => {
    const hit = makeHit("chunk-1");
    const model = fakeModel();
    (model.decide as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: "not_found",
      answer: null,
      citedChunkIds: [],
    });
    const vectorStore = fakeVectorStore([hit]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("¿Cuál es el horario?", ["v1"]);

    expect(result).toEqual({
      status: "not_found",
      answer: null,
      citations: [],
    });
  });

  it("returns ambiguous when the model says ambiguous", async () => {
    const hit = makeHit("chunk-1");
    const model = fakeModel();
    (model.decide as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: "ambiguous",
      answer: null,
      citedChunkIds: [],
    });
    const vectorStore = fakeVectorStore([hit]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("¿Cuál es la normativa?", ["v1"]);

    expect(result).toEqual({
      status: "ambiguous",
      answer: null,
      citations: [],
    });
  });

  it("rejects a model citation that was not retrieved", async () => {
    const hit = makeHit("chunk-1");
    const model = fakeModel();
    // First call: cites a chunk that wasn't retrieved
    model.decide.mockResolvedValueOnce({
      status: "found",
      answer: "Texto",
      citedChunkIds: ["invented"],
    });
    // Repair call: also cites invalid chunk
    model.decide.mockResolvedValueOnce({
      status: "found",
      answer: "Texto again",
      citedChunkIds: ["invented"],
    });
    const vectorStore = fakeVectorStore([hit]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    await expect(service.ask("Pregunta", ["v1"])).rejects.toMatchObject({
      code: "MODEL_OUTPUT_INVALID",
    });
    expect(model.decide).toHaveBeenCalledTimes(2);
  });

  it("retries once on invalid output then fails", async () => {
    const hit = makeHit("chunk-1");
    const model = fakeModel();
    // First call: invalid output (empty citedChunkIds for found)
    model.decide
      .mockResolvedValueOnce({
        status: "found",
        answer: "Texto",
        citedChunkIds: [],
      })
      .mockResolvedValueOnce({
        status: "found",
        answer: "Texto again",
        citedChunkIds: ["invented"],
      });
    const vectorStore = fakeVectorStore([hit]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    await expect(service.ask("Pregunta", ["v1"])).rejects.toMatchObject({
      code: "MODEL_OUTPUT_INVALID",
    });
    expect(model.decide).toHaveBeenCalledTimes(2);
  });

  it("de-duplicates chunk IDs while preserving score order", async () => {
    const hit1 = makeHit("chunk-1", { score: 0.9 });
    const hit2 = makeHit("chunk-1", { score: 0.7 }); // duplicate
    const hit3 = makeHit("chunk-2", { score: 0.6 });
    const model = fakeModel();
    model.decide.mockResolvedValueOnce({
      status: "found",
      answer: "Respuesta",
      citedChunkIds: ["chunk-1", "chunk-2"],
    });
    const vectorStore = fakeVectorStore([hit1, hit2, hit3]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("Pregunta", ["v1"]);

    expect(result.status).toBe("found");
    expect(result.citations).toHaveLength(2);
    expect(result.citations[0].excerpt).toBeDefined();
  });

  it("trims excerpts to approximately 300 characters", async () => {
    const longText = "a".repeat(500);
    const hit = makeHit("chunk-1", {
      payload: { ...makeHit("chunk-1").payload, text: longText },
    });
    const model = fakeModel();
    model.decide.mockResolvedValueOnce({
      status: "found",
      answer: "Respuesta",
      citedChunkIds: ["chunk-1"],
    });
    const vectorStore = fakeVectorStore([hit]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("Pregunta", ["v1"]);

    expect(result.citations[0].excerpt).toBe("a".repeat(300));
  });

  it("throws QUESTION_QUEUE_TIMEOUT when the gate times out", async () => {
    const model = fakeModel();
    const vectorStore = fakeVectorStore([makeHit("chunk-1")]);
    const gate = fakeGate();
    gate._mock.mockRejectedValueOnce(
      Object.assign(new Error("queue timeout"), { code: "QUEUE_TIMEOUT" }),
    );
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    await expect(service.ask("Pregunta", ["v1"])).rejects.toMatchObject({
      code: "QUESTION_QUEUE_TIMEOUT",
    });
  });

  it("throws QUESTION_QUEUE_SATURATED when the gate rejects with 429", async () => {
    const model = fakeModel();
    const vectorStore = fakeVectorStore([makeHit("chunk-1")]);
    const gate = fakeGate();
    gate._mock.mockRejectedValueOnce(
      Object.assign(new Error("saturated"), {
        code: "QUEUE_SATURATED",
        retryAfterSeconds: 1,
      }),
    );
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    await expect(service.ask("Pregunta", ["v1"])).rejects.toMatchObject({
      code: "QUESTION_QUEUE_SATURATED",
      retryAfterSeconds: 1,
    });
  });

  it("rejects empty or too-long questions", async () => {
    const model = fakeModel();
    const vectorStore = fakeVectorStore([]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    await expect(service.ask("", ["v1"])).rejects.toMatchObject({
      code: "QUESTION_INVALID",
    });
    await expect(service.ask("a".repeat(1001), ["v1"])).rejects.toMatchObject({
      code: "QUESTION_INVALID",
    });
  });

  it("uses empty version list for not_found when no versions are allowed", async () => {
    const model = fakeModel();
    const vectorStore = fakeVectorStore([]);
    const gate = fakeGate();
    const service = new QuestionService({
      model,
      vectorStore,
      gate,
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("Pregunta", []);

    expect(result).toEqual({
      status: "not_found",
      answer: null,
      citations: [],
    });
    expect(vectorStore.search).toHaveBeenCalledWith(
      expect.any(Array),
      [],
      6,
      0.35,
    );
  });

  it("includes the Canary date and deadline and URL rules in the prompt", async () => {
    const model = fakeModel();
    const service = new QuestionService({
      model,
      vectorStore: fakeVectorStore([makeHit("chunk-1")]),
      gate: fakeGate(),
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    await service.ask("¿Cuál es el plazo?", ["v1"]);

    const prompt = model.decide.mock.calls[0]?.[0].system;
    expect(prompt).toContain("29/11/2026");
    expect(prompt).toMatch(/si un plazo ya ha pasado.*no inventes/iu);
    expect(prompt).toMatch(/no escribas URLs/iu);
  });

  it("repairs a found answer containing a URL and reuses the same prompt", async () => {
    const model = fakeModel();
    model.decide
      .mockResolvedValueOnce({
        status: "found",
        answer: "Consulta https://example.com/matricula",
        citedChunkIds: ["chunk-1"],
      })
      .mockResolvedValueOnce({
        status: "found",
        answer: "El plazo terminó el 15 de julio.",
        citedChunkIds: ["chunk-1"],
      });
    const service = new QuestionService({
      model,
      vectorStore: fakeVectorStore([makeHit("chunk-1")]),
      gate: fakeGate(),
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    const result = await service.ask("¿Cuál es el plazo?", ["v1"]);

    expect(model.decide).toHaveBeenCalledTimes(2);
    expect(model.decide.mock.calls[0]?.[0].system).toBe(
      model.decide.mock.calls[1]?.[0].system,
    );
    expect(result.answer).not.toMatch(/https?:\/\//iu);
  });

  it("rejects a found answer when the repair still contains a URL", async () => {
    const model = fakeModel();
    model.decide
      .mockResolvedValueOnce({
        status: "found",
        answer: "Consulta https://example.com/primero",
        citedChunkIds: ["chunk-1"],
      })
      .mockResolvedValueOnce({
        status: "found",
        answer: "Consulta http://example.com/segundo",
        citedChunkIds: ["chunk-1"],
      });
    const service = new QuestionService({
      model,
      vectorStore: fakeVectorStore([makeHit("chunk-1")]),
      gate: fakeGate(),
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
    });

    await expect(service.ask("Pregunta", ["v1"])).rejects.toMatchObject({
      code: "MODEL_OUTPUT_INVALID",
    });
    expect(model.decide).toHaveBeenCalledTimes(2);
  });

  it("fails rather than dropping a citation whose Source context is missing", async () => {
    const service = new QuestionService({
      model: fakeModel(),
      vectorStore: fakeVectorStore([makeHit("chunk-1")]),
      gate: fakeGate(),
      topK: 6,
      scoreThreshold: 0.35,
      sources: { citationContext: vi.fn(() => new Map()) },
      clock: fixedClock,
    });

    await expect(service.ask("Pregunta", ["v1"])).rejects.toMatchObject({
      code: "CITATION_CONTEXT_MISSING",
    });
  });
});
