import { describe, expect, it } from "vitest";
import type {
  EvaluationReport,
  ModelReport,
  RepetitionResult,
  ReportIdentity,
} from "../../scripts/evaluation/evaluation.types.js";
import {
  buildModelReport,
  compareReports,
  formatComparison,
  renderMarkdown,
  repetitionPassed,
  reportBaseName,
} from "../../scripts/evaluation/report.js";

const thresholds = { faithfulness: 0.8, relevancy: 0.8 };

const identity: ReportIdentity = {
  referenceHash: "ref",
  snapshotVersion: 1,
  embeddingModel: "qwen3-embedding:0.6b",
  promptVersion: "v1",
  promptHash: "abc",
  judgeModel: "phi4:14b",
  judgePromptVersion: 1,
  judgePromptHash: "def",
  repetitions: 3,
  passesRequired: 2,
  topK: 8,
  scoreThreshold: 0,
  faithfulnessThreshold: 0.8,
  relevancyThreshold: 0.8,
  evaluationDate: "2026-11-29T10:00:00.000Z",
};

function rep(overrides: Partial<RepetitionResult> = {}): RepetitionResult {
  return {
    status: "found",
    errorCode: null,
    checks: { passed: true, failures: [] },
    judge: { faithfulness: 1, answerRelevancy: 1, unsupportedClaims: [] },
    judgeError: null,
    answer: "respuesta",
    citationIds: ["c1"],
    tokens: { input: 100, output: 20 },
    latencyMs: 1000,
    passed: true,
    ...overrides,
  };
}

const failing = rep({
  passed: false,
  checks: {
    passed: false,
    failures: [{ code: "MISSING_FACT", detail: "600 horas" }],
  },
});

function model(name: string, outcomes: Record<string, boolean[]>): ModelReport {
  return buildModelReport(
    name,
    name === "gemma3:12b",
    Object.entries(outcomes).map(([id, passes]) => ({
      id,
      repetitions: passes.map((passed) => (passed ? rep() : failing)),
    })),
    2,
  );
}

function report(
  models: ModelReport[],
  overrides: Partial<ReportIdentity> = {},
): EvaluationReport {
  return {
    schema: "connectia-evaluation-report/v1",
    recordedAt: "2026-12-12T10:00:00.000Z",
    gitSha: "0123456789abcdef",
    identity: { ...identity, ...overrides },
    models,
  };
}

describe("evaluation report", () => {
  it("a repetition passes only with dictamen A and both judge scores at the threshold", () => {
    expect(repetitionPassed(rep(), "found", thresholds)).toBe(true);
    expect(
      repetitionPassed(
        rep({
          judge: {
            faithfulness: 0.79,
            answerRelevancy: 1,
            unsupportedClaims: [],
          },
        }),
        "found",
        thresholds,
      ),
    ).toBe(false);
    expect(repetitionPassed(rep({ judge: null }), "found", thresholds)).toBe(
      false,
    );
    expect(repetitionPassed(failing, "found", thresholds)).toBe(false);
    expect(
      repetitionPassed(
        rep({ status: "not_found", judge: null, answer: null }),
        "not_found",
        thresholds,
      ),
    ).toBe(true);
  });

  it("renders a markdown table with 2/3 per question", () => {
    const markdown = renderMarkdown(
      report([
        model("gemma3:12b", {
          a: [true, true, false],
          b: [false, false, true],
        }),
        model("gemma3:4b", { a: [true, true, true], b: [false, false, false] }),
      ]),
    );
    expect(markdown).toContain(
      "| Pregunta | gemma3:12b (producción) | gemma3:4b |",
    );
    expect(markdown).toContain("| a | ✔ 2/3 | ✔ 3/3 |");
    expect(markdown).toContain("| b | ✖ 1/3 | ✖ 0/3 |");
    expect(markdown).toContain("MISSING_FACT: 600 horas");
    expect(markdown).toContain("phi4:14b");
    expect(markdown).toContain("0123456");
  });

  it("summary counts questions passed", () => {
    const summary = model("gemma3:12b", {
      a: [true, true, false],
      b: [false, false, true],
      c: [true, true, true],
    }).summary;
    expect(summary).toMatchObject({
      questions: 3,
      questionsPassed: 2,
      repetitions: 9,
      repetitionsPassed: 6,
      meanLatencyMs: 1000,
    });
  });

  it("compare rejects a run with a different judge model and names it", () => {
    const base = report([model("gemma3:12b", { a: [true, true, true] })]);
    const head = report([model("gemma3:12b", { a: [true, true, true] })], {
      judgeModel: "otro-juez",
    });
    const comparison = compareReports(base, head);
    expect(comparison.comparable).toBe(false);
    expect(comparison.reasons).toEqual(["judgeModel: phi4:14b → otro-juez"]);
    expect(formatComparison(comparison)).toMatch(/judgeModel/);
  });

  it("compare prints per-question deltas when identities match", () => {
    const base = report([
      model("gemma3:12b", { a: [true, true, true], b: [true, false, false] }),
    ]);
    const head = report([
      model("gemma3:12b", { a: [true, false, false], b: [true, true, true] }),
      model("qwen3:8b", { a: [true, true, true] }),
    ]);
    const comparison = compareReports(base, head);
    expect(comparison.comparable).toBe(true);
    expect(comparison.deltas).toEqual([
      { model: "gemma3:12b", question: "a", before: 3, after: 1 },
      { model: "gemma3:12b", question: "b", before: 1, after: 3 },
      { model: "qwen3:8b", question: "a", before: null, after: 3 },
    ]);
    const text = formatComparison(comparison);
    expect(text).toContain("gemma3:12b · a: 3/3 → 1/3 (-2)");
    expect(text).toContain("qwen3:8b · a: — → 3/3");
  });

  it("names report files by UTC date, time and short sha", () => {
    expect(
      reportBaseName(new Date("2026-12-12T23:30:05Z"), "0123456789", false),
    ).toBe("2026-12-12-233005-0123456");
    expect(
      reportBaseName(new Date("2026-12-12T23:30:05Z"), "0123456789", true),
    ).toBe("2026-12-12-233005-0123456-gate");
  });

  it("gives two runs of the same commit on the same day different names", () => {
    const sha = "0123456789";
    expect(
      reportBaseName(new Date("2026-12-12T21:06:00Z"), sha, false),
    ).not.toBe(reportBaseName(new Date("2026-12-12T21:53:00Z"), sha, false));
  });
});
