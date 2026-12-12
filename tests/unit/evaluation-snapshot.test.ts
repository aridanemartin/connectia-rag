import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SnapshotManifest } from "../../scripts/evaluation/evaluation.types.js";
import {
  documentIdFor,
  loadSnapshot,
  versionIdFor,
  writeSnapshot,
} from "../../scripts/evaluation/snapshot.js";
import type { ChunkPayload } from "../../src/infra/vector-store/vector-store.types.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "eval-snapshot-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

function payload(chunkIndex: number): ChunkPayload {
  return {
    documentId: documentIdFor("fuente"),
    versionId: versionIdFor("fuente"),
    documentTitle: "Fuente",
    academicYear: "2026-2027",
    sectionPath: ["Sección"],
    section: "Sección",
    chunkIndex,
    contentHash: "hash",
    text: `texto ${chunkIndex}`,
    links: [],
  };
}

/** Two chunks and one question of 4 dimensions each. */
function sample(): { manifest: SnapshotManifest; vectors: Float32Array } {
  const manifest: SnapshotManifest = {
    formatVersion: 1,
    embeddingModel: "test-embed",
    dimensions: 4,
    distance: "Cosine",
    recordedAt: "2026-12-12T00:00:00.000Z",
    sources: [
      {
        key: "fuente",
        url: "https://example.org/fuente",
        audience: "guest",
        academicYear: "2026-2027",
        documentId: documentIdFor("fuente"),
        versionId: versionIdFor("fuente"),
        contentHash: "hash",
        chunks: [
          {
            pointId: "00000000-0000-4000-8000-000000000001",
            payload: payload(0),
            embeddingTextHash: "a",
            offsetBytes: 0,
            lengthFloats: 4,
          },
          {
            pointId: "00000000-0000-4000-8000-000000000002",
            payload: payload(1),
            embeddingTextHash: "b",
            offsetBytes: 16,
            lengthFloats: 4,
          },
        ],
      },
    ],
    questions: [
      { id: "pregunta", textHash: "c", offsetBytes: 32, lengthFloats: 4 },
    ],
  };
  const vectors = new Float32Array([
    0.1, 0.2, 0.3, 0.4, -0.5, 0.25, 0.125, 1, 0.9, 0.8, 0.7, 0.6,
  ]);
  return { manifest, vectors };
}

describe("evaluation snapshot", () => {
  it("manifest and vectors round-trip", () => {
    const dir = tempDir();
    const { manifest, vectors } = sample();
    writeSnapshot(dir, manifest, vectors);

    const snapshot = loadSnapshot(dir);
    expect(snapshot.manifest).toEqual(manifest);
    const second = snapshot.vectorOf(16, 4);
    for (const [index, value] of [-0.5, 0.25, 0.125, 1].entries()) {
      expect(second[index]).toBeCloseTo(value, 6);
    }
  });

  it("vectorOf rejects out-of-range offset", () => {
    const dir = tempDir();
    const { manifest, vectors } = sample();
    writeSnapshot(dir, manifest, vectors);
    const snapshot = loadSnapshot(dir);

    expect(() => snapshot.vectorOf(48, 4)).toThrow(/fuera de rango/);
    expect(() => snapshot.vectorOf(3, 4)).toThrow(/fuera de rango/);
  });

  it("chunkPoints returns VectorPoint with payload and vector", () => {
    const dir = tempDir();
    const { manifest, vectors } = sample();
    writeSnapshot(dir, manifest, vectors);

    const points = loadSnapshot(dir).chunkPoints();
    expect(points).toHaveLength(2);
    expect(points[1]?.id).toBe("00000000-0000-4000-8000-000000000002");
    expect(points[1]?.payload).toEqual(payload(1));
    expect(points[1]?.vector[3]).toBeCloseTo(1, 6);
  });

  it("question vectors are addressable by id", () => {
    const dir = tempDir();
    const { manifest, vectors } = sample();
    writeSnapshot(dir, manifest, vectors);
    const snapshot = loadSnapshot(dir);

    expect(snapshot.questionVector("pregunta")[0]).toBeCloseTo(0.9, 6);
    expect(() => snapshot.questionVector("otra")).toThrow(/otra/);
  });

  it("synthetic ids are reproducible and distinct per source", () => {
    expect(versionIdFor("a")).toBe(versionIdFor("a"));
    expect(versionIdFor("a")).not.toBe(versionIdFor("b"));
    expect(documentIdFor("a")).not.toBe(versionIdFor("a"));
  });

  it("rejects writing vectors whose length does not match the manifest", () => {
    const dir = tempDir();
    const { manifest } = sample();
    expect(() => writeSnapshot(dir, manifest, new Float32Array(8))).toThrow();
  });
});
