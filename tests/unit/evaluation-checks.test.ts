import { describe, expect, it } from "vitest";
import {
  checkAnswer,
  extractNumbers,
  normalizeForChecks,
} from "../../scripts/evaluation/checks.js";
import type {
  EvaluationQuestion,
  InjectedChunk,
} from "../../scripts/evaluation/evaluation.types.js";
import type { QuestionResponse } from "../../src/questions/questions.types.js";

const question: EvaluationQuestion = {
  id: "convalidaciones-ects",
  question: "¿Cuál es el límite de módulos que puedo convalidar?",
  audience: "guest",
  expectedStatus: "found",
  expectedSourceKeys: ["convalidaciones"],
  expectedSections: ["1. Convalidaciones con estudios universitarios."],
  requiredFacts: ["60%", "ECTS"],
};

const injected: InjectedChunk[] = [
  {
    chunkId: "chunk-a",
    text: "No superará el 60% de los créditos ECTS. Plazo del 2 al 9 de julio de 2026, curso 2026-2027. Tasa de 1500 euros.",
  },
  { chunkId: "chunk-b", text: "Horario de 8:00 a 14:00." },
];
const injectedIds = new Set(injected.map((chunk) => chunk.chunkId));

function found(answer: string): QuestionResponse {
  return { status: "found", answer, citations: [] };
}

function check(
  response: QuestionResponse,
  overrides: Partial<Parameters<typeof checkAnswer>[0]> = {},
) {
  return checkAnswer({
    question,
    response,
    citedChunkIds: ["chunk-a"],
    injected,
    injectedIds,
    ...overrides,
  });
}

describe("dictamen A: deterministic answer checks", () => {
  it("passes when every required fact is present", () => {
    const result = check(
      found("Como máximo el 60 % de los créditos ECTS del ciclo."),
    );
    expect(result).toEqual({ passed: true, failures: [] });
  });

  it("fails naming the missing fact", () => {
    const result = check(found("Como máximo el 60% de los créditos."));
    expect(result.passed).toBe(false);
    expect(result.failures).toEqual([{ code: "MISSING_FACT", detail: "ECTS" }]);
  });

  it("compares facts without case or diacritics", () => {
    const result = check(found("El 60% de los creditos ects."), {
      question: { ...question, requiredFacts: ["60%", "créditos ECTS"] },
    });
    expect(result.passed).toBe(true);
  });

  it("accepts any alternative of an anyOf fact, normalized", () => {
    const withAlternatives = {
      ...question,
      requiredFacts: ["60%", { anyOf: ["finalizó", "ya ha pasado"] }],
    };
    expect(
      check(found("El plazo del 60% finalizo."), {
        question: withAlternatives,
      }).passed,
    ).toBe(true);
    expect(
      check(found("Del 60%, y el plazo ya ha pasado."), {
        question: withAlternatives,
      }).passed,
    ).toBe(true);
  });

  it("fails an anyOf fact when no alternative is present, naming them all", () => {
    const result = check(found("El plazo del 60% sigue abierto."), {
      question: {
        ...question,
        requiredFacts: ["60%", { anyOf: ["finalizó", "ya ha pasado"] }],
      },
    });
    expect(result.failures).toEqual([
      { code: "MISSING_FACT", detail: "finalizó | ya ha pasado" },
    ]);
  });

  it("fails when the answer invents a number not in the context", () => {
    const result = check(
      found("El 60% de los créditos ECTS, unos 45 módulos."),
    );
    expect(result.failures).toEqual([
      { code: "INVENTED_NUMBER", detail: "45" },
    ]);
  });

  it("accepts 1.500 when the context says 1500", () => {
    const result = check(
      found("El 60% de los créditos ECTS y una tasa de 1.500 euros."),
    );
    expect(result.passed).toBe(true);
  });

  it("reads 2026-2027 as two numbers that are both in the context", () => {
    expect(extractNumbers(normalizeForChecks("curso 2026-2027"))).toEqual([
      "2026",
      "2027",
    ]);
    const result = check(
      found("En el curso 2026-2027, el 60% de los créditos ECTS."),
    );
    expect(result.passed).toBe(true);
  });

  it("accepts 08:00 when the context says 8:00", () => {
    const result = check(
      found("De 08:00 a 14:00, el 60% de los créditos ECTS."),
      { citedChunkIds: ["chunk-a", "chunk-b"] },
    );
    expect(result.passed).toBe(true);
  });

  it("does not read the digits of a chunk id as numbers", () => {
    const result = check(
      found(
        "El 60% de los créditos ECTS. [fb1f956c-6d8b-5ba9-b0a5-ea4bb3283d7e]",
      ),
    );
    expect(result).toEqual({ passed: true, failures: [] });
  });

  it("fails when a citation is outside the injected set", () => {
    const result = check(found("El 60% de los créditos ECTS."), {
      citedChunkIds: ["chunk-a", "chunk-z"],
    });
    expect(result.failures).toEqual([
      { code: "FOREIGN_CITATION", detail: "chunk-z" },
    ]);
  });

  it("fails on a URL", () => {
    const result = check(
      found("El 60% de los créditos ECTS, ver https://example.org."),
    );
    expect(result.failures.map((failure) => failure.code)).toContain(
      "URL_IN_ANSWER",
    );
  });

  it("fails when the status differs from the expected one", () => {
    const result = check(
      { status: "not_found", answer: null, citations: [] },
      { citedChunkIds: [] },
    );
    expect(result.failures).toEqual([
      { code: "STATUS", detail: "esperado found, obtenido not_found" },
    ]);
  });

  it("not_found requires no answer and no citations", () => {
    const notFound: EvaluationQuestion = {
      ...question,
      expectedStatus: "not_found",
      expectedSourceKeys: [],
      expectedSections: [],
      requiredFacts: [],
    };
    expect(
      check(
        { status: "not_found", answer: null, citations: [] },
        { question: notFound, citedChunkIds: [] },
      ),
    ).toEqual({ passed: true, failures: [] });

    // The service drops the explanation and citations of a refusal, so only
    // what the user receives counts, not the model's raw citations.
    expect(
      check(
        { status: "not_found", answer: null, citations: [] },
        { question: notFound, citedChunkIds: ["chunk-a"] },
      ),
    ).toEqual({ passed: true, failures: [] });

    const answered = check(found("El seguro cuesta 60%."), {
      question: notFound,
    });
    expect(answered.passed).toBe(false);
    expect(answered.failures[0]?.code).toBe("STATUS");
  });
});
