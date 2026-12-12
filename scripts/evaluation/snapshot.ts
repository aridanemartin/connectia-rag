import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { v5 as uuidv5 } from "uuid";
import type { VectorPoint } from "../../src/infra/vector-store/vector-store.types.js";
import type { LoadedSnapshot, SnapshotManifest } from "./evaluation.types.js";

/** Namespace of the synthetic document and version ids of the snapshot. */
export const EVAL_SNAPSHOT_NAMESPACE = "6f1d2c1e-3b7a-5c9e-9a41-2f0d8e6b4c13";

export const SNAPSHOT_MANIFEST_FILE = "manifest.json";
export const SNAPSHOT_VECTORS_FILE = "vectors.bin";

const FLOAT_BYTES = 4;

/** Reproducible document id of a fixture Source. */
export function documentIdFor(key: string): string {
  return uuidv5(`document:${key}`, EVAL_SNAPSHOT_NAMESPACE);
}

/**
 * Reproducible version id of a fixture Source. The chunker derives each
 * pointId from it, so the same fixtures always produce the same points.
 */
export function versionIdFor(key: string): string {
  return uuidv5(`version:${key}`, EVAL_SNAPSHOT_NAMESPACE);
}

function expectedFloats(manifest: SnapshotManifest): number {
  const chunkFloats = manifest.sources
    .flatMap((source) => source.chunks)
    .reduce((total, chunk) => total + chunk.lengthFloats, 0);
  const questionFloats = manifest.questions.reduce(
    (total, question) => total + question.lengthFloats,
    0,
  );
  return chunkFloats + questionFloats;
}

/**
 * Writes `manifest.json` (pretty-printed, for humans and diffs) and
 * `vectors.bin` (the concatenated Float32LE vectors) into `dir`.
 *
 * @throws when the vector count does not match the manifest ranges.
 */
export function writeSnapshot(
  dir: string,
  manifest: SnapshotManifest,
  vectors: Float32Array,
): void {
  const floats = expectedFloats(manifest);
  if (vectors.length !== floats) {
    throw new Error(
      `El manifiesto describe ${floats} floats y se recibieron ${vectors.length}.`,
    );
  }
  const buffer = Buffer.alloc(vectors.length * FLOAT_BYTES);
  for (const [index, value] of vectors.entries()) {
    buffer.writeFloatLE(value, index * FLOAT_BYTES);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, SNAPSHOT_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(join(dir, SNAPSHOT_VECTORS_FILE), buffer);
}

/** Loads a snapshot written by writeSnapshot. */
export function loadSnapshot(dir: string): LoadedSnapshot {
  const manifest = JSON.parse(
    readFileSync(join(dir, SNAPSHOT_MANIFEST_FILE), "utf8"),
  ) as SnapshotManifest;
  const buffer = readFileSync(join(dir, SNAPSHOT_VECTORS_FILE));

  const vectorOf = (offsetBytes: number, lengthFloats: number): number[] => {
    const end = offsetBytes + lengthFloats * FLOAT_BYTES;
    if (
      !Number.isInteger(offsetBytes) ||
      offsetBytes < 0 ||
      offsetBytes % FLOAT_BYTES !== 0 ||
      lengthFloats <= 0 ||
      end > buffer.length
    ) {
      throw new Error(
        `Vector fuera de rango: offset ${offsetBytes}, ${lengthFloats} floats, ${buffer.length} bytes.`,
      );
    }
    const vector: number[] = [];
    for (let at = offsetBytes; at < end; at += FLOAT_BYTES) {
      vector.push(buffer.readFloatLE(at));
    }
    return vector;
  };

  return {
    manifest,
    vectorOf,
    chunkPoints: () =>
      manifest.sources.flatMap((source) =>
        source.chunks.map(
          (chunk): VectorPoint => ({
            id: chunk.pointId,
            vector: vectorOf(chunk.offsetBytes, chunk.lengthFloats),
            payload: chunk.payload,
          }),
        ),
      ),
    questionVector: (id) => {
      const question = manifest.questions.find((entry) => entry.id === id);
      if (!question) {
        throw new Error(
          `La instantánea no tiene vector para la pregunta ${id}.`,
        );
      }
      return vectorOf(question.offsetBytes, question.lengthFloats);
    },
  };
}
