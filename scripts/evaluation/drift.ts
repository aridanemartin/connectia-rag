import { embeddingTextHash, RECORD_COMMAND } from "./corpus.js";
import type { SnapshotDriftInput } from "./evaluation.types.js";

const SOURCE_FIELDS = ["url", "audience", "academicYear"] as const;

/**
 * Lists every way the recorded snapshot no longer matches the fixtures:
 * (a) chunk embedding texts recomputed from the fixtures, (b) the fixture
 * manifest against the snapshot's Sources, (c) every expected Source of the
 * reference set present in the snapshot, plus each question's text.
 *
 * @returns one human-readable line per difference; empty when fresh.
 */
export function snapshotDrift(input: SnapshotDriftInput): string[] {
  const problems: string[] = [];
  const recorded = new Map(
    input.manifest.sources.map((source) => [source.key, source]),
  );

  // (b) fixture manifest ↔ snapshot manifest
  if (input.fixtures.length !== input.manifest.sources.length) {
    problems.push(
      `El manifiesto de fixtures tiene ${input.fixtures.length} Fuentes y la instantánea ${input.manifest.sources.length}.`,
    );
  }
  const fixtureKeys = new Set(input.fixtures.map((source) => source.key));
  for (const key of recorded.keys()) {
    if (!fixtureKeys.has(key)) {
      problems.push(`${key}: está en la instantánea pero no en las fixtures.`);
    }
  }

  for (const fixture of input.fixtures) {
    const snapshot = recorded.get(fixture.key);
    if (!snapshot) {
      problems.push(`${fixture.key}: falta en la instantánea.`);
      continue;
    }
    for (const field of SOURCE_FIELDS) {
      if (fixture[field] !== snapshot[field]) {
        problems.push(
          `${fixture.key}: ${field} es "${fixture[field]}" en las fixtures y "${snapshot[field]}" en la instantánea.`,
        );
      }
    }

    // (a) embedding texts recomputed from the fixture HTML
    const { contentHash, chunks } = input.chunkOf(fixture);
    if (contentHash !== snapshot.contentHash) {
      problems.push(`${fixture.key}: el contentHash del HTML ha cambiado.`);
    }
    if (chunks.length !== snapshot.chunks.length) {
      problems.push(
        `${fixture.key}: ${chunks.length} chunks recalculados y ${snapshot.chunks.length} grabados.`,
      );
    }
    for (const [index, chunk] of chunks.entries()) {
      const stored = snapshot.chunks[index];
      if (
        stored &&
        (stored.embeddingTextHash !== embeddingTextHash(chunk.embeddingText) ||
          stored.pointId !== chunk.pointId)
      ) {
        problems.push(
          `${fixture.key}: el chunk ${index} (${chunk.section}) no coincide con el grabado.`,
        );
      }
    }
  }

  // (c) reference set ↔ snapshot
  const questionVectors = new Map(
    input.manifest.questions.map((question) => [question.id, question]),
  );
  for (const question of input.questions) {
    for (const key of question.expectedSourceKeys) {
      if (!recorded.has(key)) {
        problems.push(
          `${question.id}: espera la Fuente ${key}, que no está en la instantánea.`,
        );
      }
    }
    const vector = questionVectors.get(question.id);
    if (!vector) {
      problems.push(`${question.id}: la pregunta no tiene vector grabado.`);
    } else if (vector.textHash !== embeddingTextHash(question.question)) {
      problems.push(
        `${question.id}: el texto de la pregunta cambió desde la grabación.`,
      );
    }
  }
  return problems;
}

/**
 * @throws an Error naming the re-record command and every difference when the
 * snapshot is stale, so the retrieval layer never goes green on old vectors.
 */
export function assertSnapshotFresh(input: SnapshotDriftInput): void {
  const problems = snapshotDrift(input);
  if (problems.length > 0) {
    throw new Error(
      `La instantánea está desfasada: ${RECORD_COMMAND}\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
}
