import { describe, expect, it, vi } from "vitest";
import type { FollowUpCase } from "../../scripts/evaluation/evaluation.types.js";
import {
  checkRewrite,
  loadFollowUpCases,
  runFollowUps,
  summarizeFollowUps,
} from "../../scripts/evaluation/follow-ups.js";
import type { CondensePrompt } from "../../src/infra/models/models.types.js";
import { generation } from "../support/model-generation.js";

const pythonSchedule: FollowUpCase = {
  id: "fu-test",
  question: "¿y el de python?",
  history: [
    { question: "¿Qué horario tiene Ciberseguridad?", answer: "De mañana." },
  ],
  mustInclude: ["python", { anyOf: ["horario", "turno"] }],
  mustNotInclude: ["cuantas horas"],
};

describe("checkRewrite", () => {
  it("passes a rewrite with every fact and nothing forbidden, ignoring accents and case", () => {
    expect(
      checkRewrite(pythonSchedule, "¿Qué HORARIO tiene el curso de Pythón?"),
    ).toEqual({
      missing: [],
      forbidden: [],
    });
  });

  it("names the missing facts and the forbidden ones it found", () => {
    expect(
      checkRewrite(pythonSchedule, "¿Cuántas horas dura el curso de Python?"),
    ).toEqual({ missing: ["horario | turno"], forbidden: ["cuantas horas"] });
  });
});

describe("runFollowUps", () => {
  it("rewrites every case each repetition with the production prompt", async () => {
    const condense = vi.fn(async (_prompt: CondensePrompt) =>
      generation(
        { question: "¿Qué horario tiene el curso de Python?" },
        { outputTokens: 40 },
      ),
    );

    const attempts = await runFollowUps({ condense }, [pythonSchedule], 2);

    expect(condense).toHaveBeenCalledTimes(2);
    expect(condense.mock.calls[0]?.[0]).toMatchObject({
      question: "¿y el de python?",
      history: pythonSchedule.history,
    });
    expect(attempts.map((attempt) => attempt.passed)).toEqual([true, true]);
    expect(attempts[0]?.outputTokens).toBe(40);
  });

  it("scores a malformed or failed rewrite as the unchanged question", async () => {
    const condense = vi
      .fn()
      .mockResolvedValueOnce(generation("no es JSON"))
      .mockRejectedValueOnce(new Error("aborted"));

    const attempts = await runFollowUps({ condense }, [pythonSchedule], 2);

    expect(attempts.map((attempt) => attempt.rewritten)).toEqual([
      "¿y el de python?",
      "¿y el de python?",
    ]);
    expect(attempts.map((attempt) => attempt.failure)).toEqual([
      "malformed output",
      "aborted",
    ]);
    expect(attempts.every((attempt) => !attempt.passed)).toBe(true);
  });
});

describe("summarizeFollowUps", () => {
  it("reports the pass rate per case and overall", () => {
    const attempt = {
      rewritten: "",
      failure: null,
      check: { missing: [], forbidden: [] },
      durationMs: 10,
      outputTokens: null,
    };
    const summary = summarizeFollowUps([
      { ...attempt, caseId: "a", repetition: 1, passed: true },
      { ...attempt, caseId: "a", repetition: 2, passed: false, durationMs: 30 },
      { ...attempt, caseId: "b", repetition: 1, passed: true },
    ]);

    expect(summary.passRate).toBeCloseTo(2 / 3);
    expect(summary.cases).toEqual([
      { caseId: "a", passed: 1, total: 2 },
      { caseId: "b", passed: 1, total: 1 },
    ]);
    expect(summary.maxDurationMs).toBe(30);
  });
});

describe("fixtures/evaluations/follow-ups.json", () => {
  it("has unique ids, earlier turns and at least one required fact per case", () => {
    const cases = loadFollowUpCases();
    expect(new Set(cases.map((item) => item.id)).size).toBe(cases.length);
    for (const item of cases) {
      expect(item.history.length).toBeGreaterThan(0);
      expect(item.mustInclude.length).toBeGreaterThan(0);
    }
  });
});
