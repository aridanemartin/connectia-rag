import { describe, expect, it, vi } from "vitest";
import type {
  CondensePrompt,
  GroundedPrompt,
} from "../../../src/infra/models/models.types.js";
import type { SearchHit } from "../../../src/infra/vector-store/vector-store.types.js";
import { GROUNDING_PROMPT_VERSION } from "../../../src/questions/prompt.js";
import { QuestionService } from "../../../src/questions/question.service.js";
import type {
  ConversationTurn,
  QuestionTrace,
} from "../../../src/questions/questions.types.js";
import type { Clock } from "../../../src/shared/shared.types.js";
import { generation } from "../../support/model-generation.js";

function fakeModel() {
  return {
    embedQuery: vi.fn(async () => [0.1, 0.2, 0.3]),
    decide: vi.fn(async (_input: GroundedPrompt) =>
      generation({
        status: "found",
        answer: "El plazo es el 15 de julio.",
        citedChunkIds: ["chunk-1"],
      }),
    ),
    condense: vi.fn(async (_input: CondensePrompt) =>
      generation({
        question:
          "¿Qué se aprende en el Curso de Especialización en Ciberseguridad?",
      }),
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
    (model.decide as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      generation({
        status: "not_found",
        answer: null,
        citedChunkIds: [],
      }),
    );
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
    (model.decide as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      generation({
        status: "ambiguous",
        answer: null,
        citedChunkIds: [],
      }),
    );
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

  it.each(["ambiguous", "not_found"] as const)(
    "accepts a %s decision that still carries an explanation and citations",
    async (status) => {
      // Models like gemma3:12b explain why they refuse; the decision is valid,
      // only the extra fields are dropped, and no retry is spent on it.
      const model = fakeModel();
      model.decide.mockResolvedValueOnce(
        generation({
          status,
          answer: "Solo se pueden convalidar módulos de Grado Superior.",
          citedChunkIds: ["chunk-1", "not-even-retrieved"],
        }),
      );
      const service = new QuestionService({
        model,
        vectorStore: fakeVectorStore([makeHit("chunk-1")]),
        gate: fakeGate(),
        topK: 6,
        scoreThreshold: 0.35,
        sources: fakeSources(),
        clock: fixedClock,
      });

      const result = await service.ask("¿Puedo convalidar?", ["v1"]);

      expect(result).toEqual({ status, answer: null, citations: [] });
      expect(model.decide).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects a model citation that was not retrieved", async () => {
    const hit = makeHit("chunk-1");
    const model = fakeModel();
    // First call: cites a chunk that wasn't retrieved
    model.decide.mockResolvedValueOnce(
      generation({
        status: "found",
        answer: "Texto",
        citedChunkIds: ["invented"],
      }),
    );
    // Repair call: also cites invalid chunk
    model.decide.mockResolvedValueOnce(
      generation({
        status: "found",
        answer: "Texto again",
        citedChunkIds: ["invented"],
      }),
    );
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
      .mockResolvedValueOnce(
        generation({
          status: "found",
          answer: "Texto",
          citedChunkIds: [],
        }),
      )
      .mockResolvedValueOnce(
        generation({
          status: "found",
          answer: "Texto again",
          citedChunkIds: ["invented"],
        }),
      );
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
    model.decide.mockResolvedValueOnce(
      generation({
        status: "found",
        answer: "Respuesta",
        citedChunkIds: ["chunk-1", "chunk-2"],
      }),
    );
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
    model.decide.mockResolvedValueOnce(
      generation({
        status: "found",
        answer: "Respuesta",
        citedChunkIds: ["chunk-1"],
      }),
    );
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
      .mockResolvedValueOnce(
        generation({
          status: "found",
          answer: "Consulta https://example.com/matricula",
          citedChunkIds: ["chunk-1"],
        }),
      )
      .mockResolvedValueOnce(
        generation({
          status: "found",
          answer: "El plazo terminó el 15 de julio.",
          citedChunkIds: ["chunk-1"],
        }),
      );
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
          answer: "Consulta http://example.com/segundo",
          citedChunkIds: ["chunk-1"],
        }),
      );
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

describe("QuestionService traces", () => {
  /** Manual monotonic clock: tests advance it to simulate elapsed time. */
  function fakeStopwatch() {
    let now = 0;
    return {
      read: () => now,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  function tracedService(
    overrides: Partial<ConstructorParameters<typeof QuestionService>[0]> = {},
  ) {
    const traces: QuestionTrace[] = [];
    const stopwatch = fakeStopwatch();
    const service = new QuestionService({
      model: fakeModel(),
      vectorStore: fakeVectorStore([makeHit("chunk-1", { score: 0.82 })]),
      gate: fakeGate(),
      topK: 6,
      scoreThreshold: 0.35,
      sources: fakeSources(),
      clock: fixedClock,
      embeddingModel: "fake-embedding-model",
      stopwatch: stopwatch.read,
      traces: { record: (trace) => void traces.push(trace) },
      ...overrides,
    });
    return { service, traces, stopwatch };
  }

  it("records a found answer with its prompt, counts and phases", async () => {
    const model = fakeModel();
    model.decide.mockResolvedValueOnce(
      generation(
        {
          status: "found",
          answer: "El plazo es el 15 de julio.",
          citedChunkIds: ["chunk-1"],
        },
        { model: "gemma3:12b", inputTokens: 1800, outputTokens: 90 },
      ),
    );
    const { service, traces } = tracedService({ model });

    await service.ask("¿Cuál es el plazo?", ["v1"], "req-1");

    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      requestId: "req-1",
      outcome: "found",
      errorCode: null,
      promptVersion: GROUNDING_PROMPT_VERSION,
      retrievedCount: 1,
      citedCount: 1,
      topScore: 0.82,
    });
    expect(traces[0]?.promptHash).toMatch(/^[0-9a-f]{12}$/);
    expect(traces[0]?.phases.map((phase) => phase.name)).toEqual([
      "embed",
      "retrieve",
      "generate",
    ]);
    expect(traces[0]?.phases[0]).toMatchObject({
      model: "fake-embedding-model",
    });
    expect(traces[0]?.phases[2]).toMatchObject({
      attempt: 1,
      model: "gemma3:12b",
      inputTokens: 1800,
      outputTokens: 90,
    });
  });

  it("separates queue wait from generation time", async () => {
    const stopwatch = fakeStopwatch();
    const model = fakeModel();
    model.decide.mockImplementationOnce(async () => {
      stopwatch.advance(200);
      return generation({
        status: "found",
        answer: "Respuesta",
        citedChunkIds: ["chunk-1"],
      });
    });
    const gate = {
      run: async <T>(operation: () => Promise<T>) => {
        stopwatch.advance(30);
        return operation();
      },
    };
    const { service, traces } = tracedService({
      model,
      gate,
      stopwatch: stopwatch.read,
    });

    await service.ask("Pregunta", ["v1"]);

    expect(traces[0]?.phases[2]).toMatchObject({
      queueMs: 30,
      durationMs: 200,
    });
  });

  it("records the retry as a second generate phase", async () => {
    const model = fakeModel();
    model.decide
      .mockResolvedValueOnce(
        generation({ status: "found", answer: "Texto", citedChunkIds: [] }),
      )
      .mockResolvedValueOnce(
        generation({
          status: "found",
          answer: "Texto",
          citedChunkIds: ["chunk-1"],
        }),
      );
    const { service, traces } = tracedService({ model });

    await service.ask("Pregunta", ["v1"]);

    const generations = traces[0]?.phases.filter(
      (phase) => phase.name === "generate",
    );
    expect(generations?.map((phase) => phase.attempt)).toEqual([1, 2]);
  });

  it("records a failed answer and still rejects the question", async () => {
    const model = fakeModel();
    model.decide.mockResolvedValue(
      generation({ status: "found", answer: "Texto", citedChunkIds: [] }),
    );
    const { service, traces } = tracedService({ model });

    await expect(service.ask("Pregunta", ["v1"])).rejects.toMatchObject({
      code: "MODEL_OUTPUT_INVALID",
    });

    expect(traces[0]).toMatchObject({
      outcome: "error",
      errorCode: "MODEL_OUTPUT_INVALID",
    });
  });

  it("records only embed and retrieve when nothing is retrieved", async () => {
    const { service, traces } = tracedService({
      vectorStore: fakeVectorStore([]),
    });

    await service.ask("Pregunta", ["v1"]);

    expect(traces[0]).toMatchObject({
      outcome: "not_found",
      retrievedCount: 0,
      topScore: null,
    });
    expect(traces[0]?.phases.map((phase) => phase.name)).toEqual([
      "embed",
      "retrieve",
    ]);
  });

  it("never stores the question or the answer text", async () => {
    const { service, traces } = tracedService();

    await service.ask("¿Cuál es el plazo de matrícula?", ["v1"]);

    const stored = JSON.stringify(traces[0]);
    expect(stored).not.toContain("plazo de matrícula");
    expect(stored).not.toContain("El plazo es el 15 de julio.");
    expect(stored).not.toContain("chunk-1");
  });

  it("answers even when recording the trace fails", async () => {
    const { service } = tracedService({
      traces: {
        record: () => {
          throw new Error("disk full");
        },
      },
    });

    await expect(service.ask("Pregunta", ["v1"])).resolves.toMatchObject({
      status: "found",
    });
  });

  describe("follow-up questions", () => {
    const cybersecurityTurn: ConversationTurn = {
      question:
        "¿Cuántas horas dura el curso de especialización en Ciberseguridad?",
      answer: "El curso de especialización en Ciberseguridad dura 720 horas.",
    };
    const rewritten =
      "¿Qué se aprende en el Curso de Especialización en Ciberseguridad?";

    function followUpService(
      overrides: Partial<ConstructorParameters<typeof QuestionService>[0]> = {},
    ) {
      const traces: QuestionTrace[] = [];
      const model = fakeModel();
      const diagnostics = { record: vi.fn(async () => {}) };
      const service = new QuestionService({
        model,
        vectorStore: fakeVectorStore([makeHit("chunk-1")]),
        gate: fakeGate(),
        topK: 6,
        scoreThreshold: 0.35,
        sources: fakeSources(),
        clock: fixedClock,
        diagnostics,
        traces: { record: (trace) => void traces.push(trace) },
        ...overrides,
      });
      return { service, model, traces, diagnostics };
    }

    it("does not rewrite a question that comes without history", async () => {
      const { service, model, traces } = followUpService();

      await service.ask("¿Qué se aprende en ese curso?", ["v1"], "req-1", []);

      expect(model.condense).not.toHaveBeenCalled();
      expect(model.embedQuery).toHaveBeenCalledWith(
        "¿Qué se aprende en ese curso?",
      );
      expect(traces[0]?.phases.map((phase) => phase.name)).not.toContain(
        "rewrite",
      );
    });

    it("searches and answers the standalone rewrite of a follow-up", async () => {
      const { service, model } = followUpService();

      await service.ask("que se aprende en ese curso?", ["v1"], "req-1", [
        cybersecurityTurn,
      ]);

      expect(model.condense).toHaveBeenCalledWith(
        expect.objectContaining({
          question: "que se aprende en ese curso?",
          history: [cybersecurityTurn],
        }),
      );
      expect(model.embedQuery).toHaveBeenCalledWith(rewritten);
      expect(model.decide.mock.calls[0]?.[0].question).toBe(rewritten);
    });

    it("never gives the history to the answering model", async () => {
      const { service, model } = followUpService();

      await service.ask("que se aprende en ese curso?", ["v1"], "req-1", [
        cybersecurityTurn,
      ]);

      const prompt = model.decide.mock.calls[0]?.[0];
      expect(JSON.stringify(prompt)).not.toContain("720 horas");
    });

    it("shows the rewrite only the latest historyTurns turns", async () => {
      const { service, model } = followUpService({ historyTurns: 2 });
      const turns: ConversationTurn[] = [1, 2, 3, 4].map((n) => ({
        question: `Pregunta ${n}`,
        answer: n === 3 ? null : `Respuesta ${n}`,
      }));

      await service.ask("¿Y eso?", ["v1"], "req-1", turns);

      expect(model.condense.mock.calls[0]?.[0].history).toEqual([
        turns[2],
        turns[3],
      ]);
    });

    it("cuts long turns before they reach the rewrite", async () => {
      const { service, model } = followUpService();

      await service.ask("¿Y eso?", ["v1"], "req-1", [
        { question: "q".repeat(3000), answer: "a".repeat(3000) },
      ]);

      const [turn] = model.condense.mock.calls[0]?.[0].history ?? [];
      expect(turn?.question.length).toBeLessThanOrEqual(1000);
      expect(turn?.answer?.length).toBeLessThanOrEqual(1000);
    });

    it("falls back to the original question when the rewrite is malformed", async () => {
      const { service, model } = followUpService();
      model.condense.mockResolvedValueOnce(generation("no es JSON"));

      await expect(
        service.ask("que se aprende en ese curso?", ["v1"], "req-1", [
          cybersecurityTurn,
        ]),
      ).resolves.toMatchObject({ status: "found" });
      expect(model.embedQuery).toHaveBeenCalledWith(
        "que se aprende en ese curso?",
      );
    });

    it("answers the original question when the rewrite call fails", async () => {
      const { service, model, traces } = followUpService();
      model.condense.mockRejectedValueOnce(
        Object.assign(new Error("This operation was aborted"), {
          name: "AbortError",
        }),
      );

      await expect(
        service.ask("que se aprende en ese curso?", ["v1"], "req-1", [
          cybersecurityTurn,
        ]),
      ).resolves.toMatchObject({ status: "found" });
      expect(model.embedQuery).toHaveBeenCalledWith(
        "que se aprende en ese curso?",
      );
      expect(traces[0]?.outcome).toBe("found");
    });

    it("runs the rewrite through the gate and maps a saturated queue", async () => {
      const gate = {
        run: vi.fn(async () => {
          throw Object.assign(new Error("full"), {
            code: "QUEUE_SATURATED",
            retryAfterSeconds: 2,
          });
        }),
      };
      const { service, model } = followUpService({ gate });

      await expect(
        service.ask("¿Y eso?", ["v1"], "req-1", [cybersecurityTurn]),
      ).rejects.toMatchObject({ code: "QUESTION_QUEUE_SATURATED" });
      expect(model.embedQuery).not.toHaveBeenCalled();
    });

    it("records the rewrite as the first phase of the trace", async () => {
      const model = fakeModel();
      model.condense.mockResolvedValueOnce(
        generation(
          { question: rewritten },
          { model: "qwen3:8b", inputTokens: 300, outputTokens: 25 },
        ),
      );
      const { service, traces } = followUpService({ model });

      await service.ask("¿Y eso?", ["v1"], "req-1", [cybersecurityTurn]);

      expect(traces[0]?.phases.map((phase) => phase.name)).toEqual([
        "rewrite",
        "embed",
        "retrieve",
        "generate",
      ]);
      expect(traces[0]?.phases[0]).toMatchObject({
        attempt: 1,
        model: "qwen3:8b",
        inputTokens: 300,
        outputTokens: 25,
      });
    });

    it("keeps the original question in diagnostics next to the searched one", async () => {
      const { service, diagnostics } = followUpService();

      await service.ask("que se aprende en ese curso?", ["v1"], "req-1", [
        cybersecurityTurn,
      ]);

      expect(diagnostics.record).toHaveBeenCalledWith(
        expect.objectContaining({
          question: "que se aprende en ese curso?",
          searchedQuestion: rewritten,
        }),
      );
    });
  });
});
