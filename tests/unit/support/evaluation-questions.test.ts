import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeForChecks } from "../../../scripts/evaluation/checks.js";
import { chunkFixture } from "../../../scripts/evaluation/corpus.js";
import type { Audience } from "../../../src/access/access.types.js";
import { normalizeExtractedText } from "../../../src/sources/content-hash.js";
import { extractorFor } from "../../../src/sources/extractors.js";
import type { FixtureSource } from "../../../src/sources/sources.types.js";
import type { EvaluationQuestionsFile } from "../../evaluations/evaluations.types.js";

const sources = JSON.parse(
  readFileSync(
    new URL("../../../fixtures/sources/manifest.json", import.meta.url),
    "utf8",
  ),
) as FixtureSource[];
const questionFile = JSON.parse(
  readFileSync(
    new URL("../../../fixtures/evaluations/questions.json", import.meta.url),
    "utf8",
  ),
) as EvaluationQuestionsFile;
const audiences: Audience[] = ["guest", "teacher"];

function headingsFor(key: string): Set<string> {
  const source = sources.find((entry) => entry.key === key);
  if (!source) return new Set();
  const document = extractorFor(source.kind).extract(
    readFileSync(
      new URL(`../../../fixtures/sources/${key}.html`, import.meta.url),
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
        // The SectionChunker merges short neighbours into one chunk named
        // "A · B"; every part of such a label must still be a real heading.
        for (const part of section.split(" · ")) {
          expect(headings, `${question.id}: unknown section ${part}`).toContain(
            part,
          );
        }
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
        "convalidaciones-ects",
        "tema-ajeno-corpus",
      ]),
    );
  });

  it("is schema v4 with required facts that the expected sections state", () => {
    expect(questionFile.schema).toBe("connectia-evaluation-questions/v4");
    for (const question of questionFile.questions) {
      if (question.expectedStatus === "not_found") {
        expect(question.requiredFacts, question.id).toEqual([]);
        continue;
      }
      expect(question.requiredFacts.length, question.id).toBeGreaterThan(0);
      const sectionText = normalizeForChecks(
        question.expectedSourceKeys
          .flatMap((key) => {
            const source = sources.find((entry) => entry.key === key);
            return source ? chunkFixture(source).chunks : [];
          })
          .filter((chunk) => question.expectedSections.includes(chunk.section))
          .map((chunk) => chunk.text)
          .join("\n"),
      );
      for (const fact of question.requiredFacts) {
        // anyOf facts check phrasing ("the deadline has passed"), which the
        // Source never states; they only need real alternatives.
        if (typeof fact !== "string") {
          expect(fact.anyOf.length, question.id).toBeGreaterThan(1);
          continue;
        }
        expect(
          sectionText.includes(normalizeForChecks(fact)),
          `${question.id}: el hecho "${fact}" no aparece en la sección esperada`,
        ).toBe(true);
      }
    }
  });
});
