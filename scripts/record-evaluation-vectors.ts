/**
 * Records the embedding snapshot used by the retrieval layer
 * (tests/evaluations/retrieval.test.ts): chunks every fixture Source exactly
 * like the IndexingWorker, embeds chunks and reference questions with the real
 * embedding model and writes fixtures/evaluations/embeddings/.
 *
 * Re-run it whenever fixtures/sources, the chunker, the extractors,
 * questions.json or the embedding model change.
 *
 *   npm run fixtures:record-eval-vectors
 */

import { fileURLToPath } from "node:url";
import { chunkPayload } from "../src/documents/indexing.worker.js";
import { OllamaProvider } from "../src/infra/models/ollama-provider.js";
import {
  chunkFixture,
  embeddingTextHash,
  loadFixtureManifest,
  loadQuestions,
  SNAPSHOT_DIR,
} from "./evaluation/corpus.js";
import type {
  SnapshotManifest,
  SnapshotSource,
} from "./evaluation/evaluation.types.js";
import { evalConfig } from "./evaluation/models.js";
import {
  documentIdFor,
  versionIdFor,
  writeSnapshot,
} from "./evaluation/snapshot.js";

const BATCH_SIZE = 16;
const FLOAT_BYTES = 4;

async function main(): Promise<void> {
  const config = evalConfig();
  const provider = new OllamaProvider(config);
  const manifest = loadFixtureManifest();
  const questions = loadQuestions().questions;

  const vectors: number[][] = [];
  let dimensions: number | null = null;
  const take = (
    vector: number[],
  ): { offsetBytes: number; lengthFloats: number } => {
    if (dimensions === null) dimensions = vector.length;
    if (vector.length !== dimensions || vector.length === 0) {
      throw new Error(
        `Dimensiones inconsistentes: ${vector.length} frente a ${dimensions}.`,
      );
    }
    const offsetBytes = vectors.length * dimensions * FLOAT_BYTES;
    vectors.push(vector);
    return { offsetBytes, lengthFloats: vector.length };
  };

  const sources: SnapshotSource[] = [];
  for (const source of manifest) {
    const { contentHash, chunks } = chunkFixture(source);
    if (chunks.length === 0) {
      throw new Error(`${source.key}: el troceado no produjo chunks.`);
    }
    const texts = chunks.map((chunk) => chunk.embeddingText);
    const embedded: number[][] = [];
    for (let start = 0; start < texts.length; start += BATCH_SIZE) {
      embedded.push(
        ...(await provider.embedDocuments(
          texts.slice(start, start + BATCH_SIZE),
        )),
      );
    }
    if (embedded.length !== chunks.length) {
      throw new Error(
        `${source.key}: ${chunks.length} chunks y ${embedded.length} vectores.`,
      );
    }
    sources.push({
      key: source.key,
      url: source.url,
      audience: source.audience,
      academicYear: source.academicYear,
      documentId: documentIdFor(source.key),
      versionId: versionIdFor(source.key),
      contentHash,
      chunks: chunks.map((chunk, index) => ({
        pointId: chunk.pointId,
        payload: chunkPayload(chunk),
        embeddingTextHash: embeddingTextHash(chunk.embeddingText),
        ...take(embedded[index] ?? []),
      })),
    });
    console.log(`${source.key}: ${chunks.length} chunks`);
  }

  const questionRanges: SnapshotManifest["questions"] = [];
  for (const question of questions) {
    questionRanges.push({
      id: question.id,
      textHash: embeddingTextHash(question.question),
      ...take(await provider.embedQuery(question.question)),
    });
  }

  if (dimensions === null) {
    throw new Error("No se grabó ningún vector.");
  }
  const snapshot: SnapshotManifest = {
    formatVersion: 1,
    embeddingModel: config.OLLAMA_EMBEDDING_MODEL,
    dimensions,
    distance: "Cosine",
    recordedAt: new Date().toISOString(),
    sources,
    questions: questionRanges,
  };
  writeSnapshot(SNAPSHOT_DIR, snapshot, Float32Array.from(vectors.flat()));
  console.log(
    `${vectors.length} vectors of ${dimensions} dims (${config.OLLAMA_EMBEDDING_MODEL}) -> ${SNAPSHOT_DIR}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
