import { describe, expect, it } from "vitest";
import {
  chunkFixture,
  loadFixtureManifest,
  loadQuestions,
  SNAPSHOT_DIR,
} from "../../scripts/evaluation/corpus.js";
import {
  assertSnapshotFresh,
  snapshotDrift,
} from "../../scripts/evaluation/drift.js";
import type {
  ChunkedFixture,
  EvaluationQuestion,
  SnapshotManifest,
} from "../../scripts/evaluation/evaluation.types.js";
import { loadSnapshot } from "../../scripts/evaluation/snapshot.js";
import type { FixtureSource } from "../../src/sources/sources.types.js";

const recorded = loadSnapshot(SNAPSHOT_DIR).manifest;
const fixtures = loadFixtureManifest();
const questions = loadQuestions().questions;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function drift(
  overrides: Partial<{
    manifest: SnapshotManifest;
    fixtures: FixtureSource[];
    questions: EvaluationQuestion[];
    chunkOf: (source: FixtureSource) => ChunkedFixture;
  }> = {},
): string[] {
  return snapshotDrift({
    manifest: recorded,
    fixtures,
    questions,
    chunkOf: chunkFixture,
    ...overrides,
  });
}

describe("evaluation snapshot drift guards", () => {
  it("the committed snapshot matches the fixtures", () => {
    expect(drift()).toEqual([]);
    expect(() =>
      assertSnapshotFresh({
        manifest: recorded,
        fixtures,
        questions,
        chunkOf: chunkFixture,
      }),
    ).not.toThrow();
  });

  it("(a) detects a chunk whose embedding text changed", () => {
    const chunkOf = (source: FixtureSource): ChunkedFixture => {
      const result = chunkFixture(source);
      if (source.key === "curso-python" && result.chunks[0]) {
        result.chunks[0] = {
          ...result.chunks[0],
          embeddingText: `${result.chunks[0].embeddingText} editado`,
        };
      }
      return result;
    };
    expect(drift({ chunkOf }).join("\n")).toMatch(/curso-python.*chunk 0/);
  });

  it("(a) detects a different number of chunks", () => {
    const chunkOf = (source: FixtureSource): ChunkedFixture => {
      const result = chunkFixture(source);
      return source.key === "convalidaciones"
        ? { ...result, chunks: result.chunks.slice(1) }
        : result;
    };
    expect(drift({ chunkOf }).join("\n")).toMatch(/convalidaciones/);
  });

  it("(b) detects a Source added to the fixture manifest", () => {
    const extra: FixtureSource = {
      ...(fixtures[0] as FixtureSource),
      key: "nueva-fuente",
      url: "https://sites.google.com/ieselrincon.es/nueva/inicio",
    };
    const first = fixtures[0] as FixtureSource;
    const chunkOf = (source: FixtureSource) =>
      chunkFixture(source.key === "nueva-fuente" ? first : source);
    expect(
      drift({ fixtures: [...fixtures, extra], chunkOf }).join("\n"),
    ).toMatch(/nueva-fuente/);
  });

  it("(b) detects a changed audience", () => {
    const changed = clone(fixtures);
    changed[2] = { ...(changed[2] as FixtureSource), audience: "teacher" };
    expect(drift({ fixtures: changed }).join("\n")).toMatch(/audience/);
  });

  it("(c) names the question and the Source missing from the snapshot", () => {
    const changed = clone(questions);
    changed[0] = {
      ...(changed[0] as EvaluationQuestion),
      expectedSourceKeys: ["fuente-inexistente"],
    };
    expect(drift({ questions: changed }).join("\n")).toMatch(
      new RegExp(`${changed[0]?.id}.*fuente-inexistente`),
    );
  });

  it("detects a reworded question", () => {
    const changed = clone(questions);
    changed[1] = {
      ...(changed[1] as EvaluationQuestion),
      question: "¿Otra redacción?",
    };
    expect(drift({ questions: changed }).join("\n")).toMatch(
      new RegExp(changed[1]?.id ?? ""),
    );
  });

  it("fails naming the re-record command", () => {
    const changed = clone(questions);
    changed[0] = {
      ...(changed[0] as EvaluationQuestion),
      expectedSourceKeys: ["fuente-inexistente"],
    };
    expect(() =>
      assertSnapshotFresh({
        manifest: recorded,
        fixtures,
        questions: changed,
        chunkOf: chunkFixture,
      }),
    ).toThrow(
      /La instantánea está desfasada: npm run fixtures:record-eval-vectors/,
    );
  });
});
