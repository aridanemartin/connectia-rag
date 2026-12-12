import { describe, expect, it } from "vitest";
import {
  loadQuestions,
  SNAPSHOT_DIR,
} from "../../scripts/evaluation/corpus.js";
import type { EvaluationQuestion } from "../../scripts/evaluation/evaluation.types.js";
import {
  EVAL_NOW,
  pinnedHitsFor,
  runAnswer,
  todayFor,
} from "../../scripts/evaluation/harness.js";
import {
  assertJudgeIsNotEvaluated,
  chatModelsFromEnv,
} from "../../scripts/evaluation/models.js";
import { loadSnapshot } from "../../scripts/evaluation/snapshot.js";
import type {
  GroundedPrompt,
  ModelGeneration,
} from "../../src/infra/models/models.types.js";

const snapshot = loadSnapshot(SNAPSHOT_DIR);
const questions = loadQuestions().questions;

function questionById(id: string): EvaluationQuestion {
  const question = questions.find((entry) => entry.id === id);
  if (!question) throw new Error(id);
  return question;
}

/** Scripted model: answers with whatever `decide` builds from the prompt. */
function scripted(decide: (prompt: GroundedPrompt) => unknown) {
  const prompts: GroundedPrompt[] = [];
  return {
    prompts,
    model: {
      decide: async (prompt: GroundedPrompt): Promise<ModelGeneration> => {
        prompts.push(prompt);
        return {
          output: decide(prompt),
          model: "scripted",
          inputTokens: 10,
          outputTokens: 5,
        };
      },
    },
  };
}

describe("pinned-context generation harness", () => {
  it("pins the top 8 recorded chunks, best first, with the expected section on top", () => {
    const question = questionById("ia-big-data-duracion");
    const hits = pinnedHitsFor(snapshot, question.id, question.audience);
    expect(hits).toHaveLength(8);
    for (let index = 1; index < hits.length; index += 1) {
      expect(hits[index - 1]?.score).toBeGreaterThanOrEqual(
        hits[index]?.score ?? 0,
      );
    }
    expect(hits[0]?.payload.section).toBe("Estructura del Curso");
    expect(hits[0]?.payload.documentTitle).toMatch(/Inteligencia Artificial/);
  });

  it("feeds the model only the pinned chunks and checks the answer", async () => {
    const question = questionById("ia-big-data-duracion");
    const pinned = pinnedHitsFor(snapshot, question.id, question.audience);
    const { model, prompts } = scripted((prompt) => ({
      status: "found",
      answer: "El curso dura 600 horas.",
      citedChunkIds: [prompt.context[0]?.chunkId],
    }));

    const run = await runAnswer({ model, question, snapshot });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.context.map((chunk) => chunk.chunkId)).toEqual(
      pinned.map((hit) => hit.id),
    );
    expect(prompts[0]?.system).toContain(todayFor(EVAL_NOW));
    expect(run.result).toMatchObject({
      status: "found",
      answer: "El curso dura 600 horas.",
      citationIds: [pinned[0]?.id],
      tokens: { input: 10, output: 5 },
      checks: { passed: true, failures: [] },
      judge: null,
    });
    expect(run.result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(run.injected).toHaveLength(8);
  });

  it("does not count today's date as an invented number", async () => {
    const question = questionById("cfgs-nuevo-ingreso-ya-paso");
    const { model } = scripted((prompt) => ({
      status: "found",
      answer: `Hoy es ${todayFor(EVAL_NOW)}: el plazo del 2 al 9 de julio de 2026 ya ha pasado.`,
      citedChunkIds: [prompt.context[0]?.chunkId],
    }));
    const run = await runAnswer({ model, question, snapshot });
    expect(run.result.checks).toEqual({ passed: true, failures: [] });
  });

  it("records a model output that fails validation twice as an error", async () => {
    const question = questionById("ia-big-data-duracion");
    const { model, prompts } = scripted(() => ({
      status: "found",
      answer: "600 horas.",
      citedChunkIds: ["chunk-inventado"],
    }));
    const run = await runAnswer({ model, question, snapshot });
    expect(prompts).toHaveLength(2);
    expect(run.result.status).toBe("error");
    expect(run.result.errorCode).toBe("MODEL_OUTPUT_INVALID");
    expect(run.result.checks.passed).toBe(false);
    expect(run.result.tokens).toEqual({ input: 20, output: 10 });
  });

  it("not_found passes without an answer", async () => {
    const question = questionById("tema-ajeno-corpus");
    const { model } = scripted(() => ({
      status: "not_found",
      answer: null,
      citedChunkIds: [],
    }));
    const run = await runAnswer({ model, question, snapshot });
    expect(run.result.checks).toEqual({ passed: true, failures: [] });
  });
});

describe("evaluation models", () => {
  it("defaults to the 2x2 matrix", () => {
    expect(chatModelsFromEnv({})).toEqual([
      "gemma3:4b",
      "gemma3:12b",
      "qwen3:8b",
      "qwen3:14b",
    ]);
    expect(chatModelsFromEnv({ EVAL_CHAT_MODELS: " a , b " })).toEqual([
      "a",
      "b",
    ]);
  });

  it("refuses a judge that is one of the evaluated models", () => {
    expect(() =>
      assertJudgeIsNotEvaluated("gemma3:12b", ["gemma3:12b"]),
    ).toThrow(/juez/);
    expect(() =>
      assertJudgeIsNotEvaluated("phi4:14b", ["gemma3:12b"]),
    ).not.toThrow();
  });
});
