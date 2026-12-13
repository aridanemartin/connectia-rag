import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/infra/persistence/database.js";
import { migrate } from "../../../src/infra/persistence/migrate.js";
import type { QuestionTrace } from "../../../src/questions/questions.types.js";
import { TraceRepository } from "../../../src/questions/trace.repository.js";
import type { Clock } from "../../../src/shared/shared.types.js";

const clock: Clock = { now: () => new Date("2026-12-12T10:00:00.000Z") };

function makeTrace(overrides: Partial<QuestionTrace> = {}): QuestionTrace {
  return {
    requestId: "req-1",
    outcome: "found",
    errorCode: null,
    promptVersion: "v1",
    promptHash: "8c68f7b2ce07",
    retrievedCount: 4,
    citedCount: 1,
    topScore: 0.82,
    phases: [
      {
        name: "embed",
        attempt: 1,
        model: "qwen3-embedding:0.6b",
        queueMs: null,
        durationMs: 41.5,
        inputTokens: null,
        outputTokens: null,
      },
      {
        name: "retrieve",
        attempt: 1,
        model: null,
        queueMs: null,
        durationMs: 6,
        inputTokens: null,
        outputTokens: null,
      },
      {
        name: "generate",
        attempt: 1,
        model: "gemma3:12b",
        queueMs: 12,
        durationMs: 3200,
        inputTokens: 1800,
        outputTokens: 90,
      },
    ],
    ...overrides,
  };
}

function createRepository() {
  const database = openDatabase(":memory:");
  migrate(database);
  return { database, repository: new TraceRepository(database, clock) };
}

describe("TraceRepository", () => {
  it("stores a trace with its phases in order and reads it back", () => {
    const { repository } = createRepository();
    const trace = makeTrace();

    repository.record(trace);

    expect(repository.listRecent(10)).toEqual([
      { ...trace, recordedAt: "2026-12-12T10:00:00.000Z" },
    ]);
  });

  it("stores the rewrite of a follow-up as a phase", () => {
    const { repository } = createRepository();
    const base = makeTrace();
    const trace = makeTrace({
      phases: [
        {
          name: "rewrite",
          attempt: 1,
          model: "qwen3:8b",
          queueMs: 3,
          durationMs: 900,
          inputTokens: 300,
          outputTokens: 25,
        },
        ...base.phases,
      ],
    });

    repository.record(trace);

    expect(
      repository.listRecent(1)[0]?.phases.map((phase) => phase.name),
    ).toEqual(["rewrite", "embed", "retrieve", "generate"]);
  });

  it("stores a failed trace with its error code", () => {
    const { repository } = createRepository();

    repository.record(
      makeTrace({ outcome: "error", errorCode: "QUESTION_QUEUE_TIMEOUT" }),
    );

    expect(repository.listRecent(1)[0]).toMatchObject({
      outcome: "error",
      errorCode: "QUESTION_QUEUE_TIMEOUT",
    });
  });

  it("has no column that could hold question or answer text", () => {
    const { database } = createRepository();
    const columns = ["question_traces", "trace_phases"].flatMap((table) =>
      database
        .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => column.name),
    );

    expect(columns).not.toContain("question");
    expect(columns).not.toContain("answer");
    expect(columns).not.toContain("retrieved_chunk_ids");
  });
});
