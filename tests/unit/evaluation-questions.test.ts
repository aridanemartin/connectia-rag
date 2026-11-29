import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeExtractedText } from "../../src/sources/content-hash.js";
import { extractorFor } from "../../src/sources/extractors.js";
import type {
  Audience,
  FixtureSource,
} from "../../src/sources/sources.types.js";
import type { EvaluationQuestionsFile } from "../evaluations/evaluations.types.js";

const sources = JSON.parse(
  readFileSync(
    new URL("../../fixtures/sources/manifest.json", import.meta.url),
    "utf8",
  ),
) as FixtureSource[];
const questionFile = JSON.parse(
  readFileSync(
    new URL("../../fixtures/evaluations/questions.json", import.meta.url),
    "utf8",
  ),
) as EvaluationQuestionsFile;
const audiences: Audience[] = ["externo", "alumno", "profesor"];

function headingsFor(key: string): Set<string> {
  const source = sources.find((entry) => entry.key === key);
  if (!source) return new Set();
  const document = extractorFor(source.kind).extract(
    readFileSync(
      new URL(`../../fixtures/sources/${key}.html`, import.meta.url),
      "utf8",
    ),
    new URL(source.url),
  );
  return new Set(
    document.blocks
      .filter((block) => block.kind === "heading")
      .map((block) => normalizeExtractedText(block.text)),
  );
}

describe("evaluation questions", () => {
  it("uses only manifest keys, valid audiences and exact extracted sections", () => {
    const keys = new Set(sources.map((source) => source.key));
    for (const question of questionFile.questions) {
      expect(audiences).toContain(question.audience);
      expect(question.expectedSourceKeys).toHaveLength(
        question.expectedSections.length,
      );
      const headings = new Set(
        question.expectedSourceKeys.flatMap((key) => [...headingsFor(key)]),
      );
      for (const key of question.expectedSourceKeys) {
        expect(keys, `${question.id}: unknown Source ${key}`).toContain(key);
      }
      for (const section of question.expectedSections) {
        expect(
          headings,
          `${question.id}: unknown section ${section}`,
        ).toContain(section);
      }
    }
  });

  it("covers all required real-source contracts", () => {
    expect(questionFile.questions.map((question) => question.id)).toEqual(
      expect.arrayContaining([
        "cfgs-nuevo-ingreso-plazo",
        "cfgs-nuevo-ingreso-ya-paso",
        "ciberseguridad-horario",
        "ia-big-data-duracion",
        "convalidaciones-ects-alumno",
        "convalidaciones-ects-externo",
        "tema-ajeno-corpus",
      ]),
    );
    const external = questionFile.questions.find(
      (question) => question.id === "convalidaciones-ects-externo",
    );
    expect(external?.expectedStatus).toBe("not_found");
    expect(external?.question).toBe(
      questionFile.questions.find(
        (question) => question.id === "convalidaciones-ects-alumno",
      )?.question,
    );
  });
});
