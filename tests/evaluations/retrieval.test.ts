/**
 * Retrieval layer (capa R) of the evaluation.
 *
 * Replays the recorded embedding snapshot (fixtures/evaluations/embeddings/,
 * real vectors from qwen3-embedding:0.6b) against a disposable Qdrant and
 * checks where each "found" question ranks its expected section. It never
 * calls Ollama, so it is deterministic and runs in CI. Requires Docker.
 *
 * Before searching, three drift guards compare the snapshot with the
 * fixtures and fail naming `npm run fixtures:record-eval-vectors`.
 *
 * Audience filtering here uses the snapshot's synthetic versionIds, not
 * SQLite: real Audience filtering is covered by the contract and lifecycle
 * tests. `not_found` questions are not ranked; refusing is generation.
 *
 * @vitest-environment node
 */

import { afterAll, beforeAll, expect, it } from "vitest";
import {
  chunkFixture,
  loadFixtureManifest,
  loadQuestions,
  SNAPSHOT_DIR,
} from "../../scripts/evaluation/corpus.js";
import { assertSnapshotFresh } from "../../scripts/evaluation/drift.js";
import { loadSnapshot } from "../../scripts/evaluation/snapshot.js";
import type { Audience } from "../../src/access/access.types.js";
import { visibleAudiences } from "../../src/access/audience.js";
import { loadConfig } from "../../src/config/env.js";
import { QdrantVectorStore } from "../../src/infra/vector-store/qdrant-vector-store.js";
import { consumerTokenEnv } from "../support/consumer-tokens.js";
import {
  type QdrantTestContext,
  startQdrantTestContext,
} from "../support/qdrant-test-context.js";
import type {
  RetrievalExpectation,
  RetrievalResult,
} from "./evaluations.types.js";

const TOP_K = 8;
const SCORE_THRESHOLD = 0;
const DEFAULT_MAX_RANK = 3;

const snapshot = loadSnapshot(SNAPSHOT_DIR);
const questions = loadQuestions().questions;
const sourceKeyByVersionId = new Map(
  snapshot.manifest.sources.map((source) => [source.versionId, source.key]),
);
const results: RetrievalResult[] = [];

let qdrant: QdrantTestContext | undefined;
let store: QdrantVectorStore | undefined;

/** Synthetic versionIds of the Sources an Audience may read. */
function allowedIdsFor(audience: Audience): string[] {
  const audiences = new Set<Audience>(visibleAudiences(audience));
  return snapshot.manifest.sources
    .filter((source) => audiences.has(source.audience))
    .map((source) => source.versionId);
}

function formatTable(rows: RetrievalResult[]): string {
  const header = "id | esperado | rank real | topScore | sección recuperada";
  return [
    header,
    ...rows.map(
      (row) =>
        `${row.id} | ${row.expected} | ${row.rank ?? "—"} | ${row.topScore?.toFixed(3) ?? "—"} | ${row.section ?? "—"}`,
    ),
  ].join("\n");
}

beforeAll(async () => {
  assertSnapshotFresh({
    manifest: snapshot.manifest,
    fixtures: loadFixtureManifest(),
    questions,
    chunkOf: chunkFixture,
  });

  qdrant = await startQdrantTestContext();
  store = new QdrantVectorStore(
    loadConfig({
      ...consumerTokenEnv("test-auth-token-with-at-least-32-characters"),
      QDRANT_URL: qdrant.clientUrl,
      QDRANT_COLLECTION: qdrant.collection,
      EMBEDDING_DIMENSIONS: String(snapshot.manifest.dimensions),
    }),
  );
  await store.ensureCollection(snapshot.manifest.dimensions);
  await store.upsert(snapshot.chunkPoints());
}, 120_000);

afterAll(async () => {
  if (results.some((row) => !row.passed)) {
    console.log(`\nCapa R — recuperación\n${formatTable(results)}\n`);
  }
  await qdrant?.stop();
}, 60_000);

const found: RetrievalExpectation[] = questions.filter(
  (question) => question.expectedStatus === "found",
);

for (const question of found) {
  it(`recuperación · ${question.id}`, async () => {
    if (!store) throw new Error("Qdrant no se inicializó.");
    const maxRank = question.maxRank ?? DEFAULT_MAX_RANK;
    const hits = await store.search(
      snapshot.questionVector(question.id),
      allowedIdsFor(question.audience),
      TOP_K,
      SCORE_THRESHOLD,
    );
    const index = hits.findIndex((hit) => {
      const key = sourceKeyByVersionId.get(hit.payload.versionId);
      return (
        key !== undefined &&
        question.expectedSourceKeys.includes(key) &&
        question.expectedSections.includes(hit.payload.section)
      );
    });
    const rank = index === -1 ? null : index + 1;
    const shown = hits[index === -1 ? 0 : index];
    const row: RetrievalResult = {
      id: question.id,
      expected: `${question.expectedSourceKeys.join(",")} › ${question.expectedSections.join(",")} (≤ ${maxRank})`,
      rank,
      passed: rank !== null && rank <= maxRank,
      section: shown?.payload.section ?? null,
      sourceKey: shown
        ? (sourceKeyByVersionId.get(shown.payload.versionId) ?? null)
        : null,
      topScore: hits[0]?.score ?? null,
    };
    results.push(row);

    expect(
      row.passed,
      `rank ${rank ?? "fuera del top"} > ${maxRank}\n${formatTable([row])}`,
    ).toBe(true);
  });
}
