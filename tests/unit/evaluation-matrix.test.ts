import { describe, expect, it } from "vitest";
import type {
  AnswerRun,
  EvaluationQuestion,
  JudgeInput,
} from "../../scripts/evaluation/evaluation.types.js";
import { gateFailures, runMatrix } from "../../scripts/evaluation/matrix.js";

const found: EvaluationQuestion = {
  id: "found-q",
  question: "¿Horas?",
  audience: "guest",
  expectedStatus: "found",
  expectedSourceKeys: ["k"],
  expectedSections: ["s"],
  requiredFacts: ["600 horas"],
};
const notFound: EvaluationQuestion = {
  ...found,
  id: "not-found-q",
  expectedStatus: "not_found",
  expectedSourceKeys: [],
  expectedSections: [],
  requiredFacts: [],
};

function answerRun(question: EvaluationQuestion, passed: boolean): AnswerRun {
  return {
    injected: [{ chunkId: "c1", text: "600 horas" }],
    today: "29/11/2026",
    result: {
      status: question.expectedStatus,
      errorCode: null,
      checks: passed
        ? { passed: true, failures: [] }
        : { passed: false, failures: [{ code: "MISSING_FACT", detail: "x" }] },
      judge: null,
      judgeError: null,
      answer: question.expectedStatus === "found" ? "600 horas" : null,
      citationIds: question.expectedStatus === "found" ? ["c1"] : [],
      tokens: { input: 1, output: 1 },
      latencyMs: 5,
      passed: false,
    },
  };
}

describe("evaluation matrix", () => {
  it("runs models in series, unloads each, then judges in a separate pass", async () => {
    const calls: string[] = [];
    const judged: JudgeInput[] = [];
    const reports = await runMatrix({
      models: ["m1", "m2"],
      productionModel: "m2",
      questions: [found, notFound],
      repetitions: 3,
      passesRequired: 2,
      thresholds: { faithfulness: 0.8, relevancy: 0.8 },
      judgeModel: "judge",
      answer: async (model, question) => {
        calls.push(`answer ${model} ${question.id}`);
        return answerRun(question, true);
      },
      judge: async (input) => {
        calls.push("judge");
        judged.push(input);
        return {
          faithfulness: 0.9,
          answerRelevancy: 0.95,
          unsupportedClaims: [],
        };
      },
      unload: async (model) => {
        calls.push(`unload ${model}`);
      },
      log: () => undefined,
    });

    const firstJudge = calls.indexOf("judge");
    expect(calls.slice(0, firstJudge)).toEqual([
      ...Array(3).fill("answer m1 found-q"),
      ...Array(3).fill("answer m1 not-found-q"),
      "unload m1",
      ...Array(3).fill("answer m2 found-q"),
      ...Array(3).fill("answer m2 not-found-q"),
      "unload m2",
    ]);
    // not_found questions never reach the judge: 2 models × 3 repetitions.
    expect(calls.filter((call) => call === "judge")).toHaveLength(6);
    expect(calls.at(-1)).toBe("unload judge");
    expect(judged[0]).toEqual({
      question: "¿Horas?",
      context: [{ chunkId: "c1", text: "600 horas" }],
      answer: "600 horas",
      today: "29/11/2026",
    });

    expect(reports.map((report) => [report.model, report.production])).toEqual([
      ["m1", false],
      ["m2", true],
    ]);
    expect(reports[1]?.questions.map((question) => question.passed)).toEqual([
      3, 3,
    ]);
    expect(reports[1]?.questions[0]?.repetitions[0]?.latencyMs).toBe(5);
  });

  it("records judge errors as failed repetitions", async () => {
    let attempt = 0;
    const reports = await runMatrix({
      models: ["m1"],
      productionModel: "m1",
      questions: [found],
      repetitions: 3,
      passesRequired: 2,
      thresholds: { faithfulness: 0.8, relevancy: 0.8 },
      judgeModel: "judge",
      answer: async (_model, question) => {
        attempt += 1;
        return answerRun(question, attempt !== 3);
      },
      judge: async () => {
        if (attempt++ === 3) throw new Error("JSON roto");
        return { faithfulness: 1, answerRelevancy: 1, unsupportedClaims: [] };
      },
      unload: async () => undefined,
      log: () => undefined,
    });
    const repetitions = reports[0]?.questions[0]?.repetitions ?? [];
    expect(repetitions.map((repetition) => repetition.passed)).toEqual([
      false,
      true,
      false,
    ]);
    expect(repetitions[0]?.judgeError).toMatch(/JSON roto/);
    expect(reports[0]?.questions[0]?.passed).toBe(1);
  });

  it("the gate fails only on the production model", () => {
    const reports = [
      {
        model: "small",
        production: false,
        questions: [{ id: "a", passed: 0, verdict: false, repetitions: [] }],
        summary: {} as never,
      },
      {
        model: "prod",
        production: true,
        questions: [
          { id: "a", passed: 2, verdict: true, repetitions: [] },
          { id: "b", passed: 1, verdict: false, repetitions: [] },
        ],
        summary: {} as never,
      },
    ];
    expect(gateFailures(reports)).toEqual(["prod · b: 1/3"]);
    expect(gateFailures(reports.slice(0, 1))).toEqual([
      "No hay modelo de producción en el informe.",
    ]);
  });
});
