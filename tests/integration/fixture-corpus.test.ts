/**
 * The recorded corpus through the real pipeline, with a scripted model.
 *
 * Registers the eight fixture Sources, runs a Comprobación of each over the
 * local fixture server and drains the real IndexingWorker. Every Source must
 * end with an ACTIVE Version, and the worker must embed exactly the texts the
 * evaluation snapshot (fixtures/evaluations/embeddings/) recorded: that is
 * what lets the retrieval layer replay production chunking without Ollama.
 *
 * Kept from the former tests/evaluations/spanish-rag.test.ts when the
 * evaluation moved to two layers (ADR 0004).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  embeddingTextHash,
  loadFixtureManifest,
  SNAPSHOT_DIR,
} from "../../scripts/evaluation/corpus.js";
import { loadSnapshot } from "../../scripts/evaluation/snapshot.js";
import { DocumentRepository } from "../../src/documents/document.repository.js";
import { IndexingWorker } from "../../src/documents/indexing.worker.js";
import { IndexingJobRepository } from "../../src/documents/indexing-job.repository.js";
import { SectionChunker } from "../../src/documents/section-chunker.js";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../src/infra/persistence/database.js";
import { migrate } from "../../src/infra/persistence/migrate.js";
import type { VectorPoint } from "../../src/infra/vector-store/vector-store.types.js";
import type { Clock } from "../../src/shared/shared.types.js";
import { SafeFetcher } from "../../src/sources/safe-fetcher.js";
import { SourceRepository } from "../../src/sources/source.repository.js";
import { SourceCheckService } from "../../src/sources/source-check.service.js";
import { startFixtureSourceServer } from "../support/fixture-source-server.js";
import type { FixtureSourceServer } from "../support/fixture-source-server.types.js";

const clock: Clock = { now: () => new Date("2026-11-29T10:00:00.000Z") };
const manifest = loadFixtureManifest();
const snapshot = loadSnapshot(SNAPSHOT_DIR).manifest;

let server: FixtureSourceServer;
let database: DatabaseConnection;

beforeEach(async () => {
  server = await startFixtureSourceServer();
  database = openDatabase(":memory:");
  migrate(database);
});

afterEach(async () => {
  await server.close();
  closeDatabase(database);
});

describe("recorded fixture corpus", () => {
  it("activates every Source and embeds exactly the snapshot's chunk texts", async () => {
    const sources = new SourceRepository(database, clock);
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock);
    // One job runs at a time, so the texts embedded since the last upsert
    // belong to the Version that upsert stores.
    let pending: string[] = [];
    const embeddedByVersion = new Map<string, string[]>();
    const upsertedByVersion = new Map<string, VectorPoint[]>();
    const checks = new SourceCheckService({
      database,
      sources,
      documents,
      jobs,
      fetcher: new SafeFetcher({
        allowedHosts: ["127.0.0.1"],
        timeoutMs: 5_000,
        maxBytes: 5 * 1024 * 1024,
        allowLocalHttp: true,
      }),
      clock,
      failureArchiveThreshold: 24,
    });
    const worker = new IndexingWorker({
      jobs,
      documents,
      sources,
      chunker: new SectionChunker(),
      models: {
        embedDocuments: vi.fn(async (texts: string[]) => {
          pending.push(...texts);
          return texts.map(() => [0.1, 0.2, 0.3]);
        }),
      },
      vectorStore: {
        ensureCollection: vi.fn().mockResolvedValue(undefined),
        upsert: vi.fn(async (points: VectorPoint[]) => {
          const versionId = points[0]?.payload.versionId ?? "";
          embeddedByVersion.set(versionId, pending);
          upsertedByVersion.set(versionId, points);
          pending = [];
        }),
        deleteVersion: vi.fn().mockResolvedValue(undefined),
      },
      clock,
      owner: "fixture-corpus",
      leaseMs: 60_000,
      embedBatchSize: 16,
      pollIntervalMs: 1_000,
      embeddingDimensions: 3,
    });

    const keyBySourceId = new Map<string, string>();
    for (const entry of manifest) {
      const source = sources.create({
        url: entry.url,
        fetchUrl: server.urlFor(entry.key),
        kind: entry.kind,
        title: entry.title,
        academicYear: entry.academicYear,
        audience: entry.audience,
        requiresReview: false,
      });
      keyBySourceId.set(source.id, entry.key);
    }

    const results = await checks.checkAll();
    expect(results.map((result) => result.outcome)).toEqual(
      manifest.map(() => "new_version"),
    );
    let processed = 0;
    while ((await worker.runOnce()) === "processed") processed += 1;
    expect(processed).toBe(manifest.length);

    for (const result of results) {
      const key = keyBySourceId.get(result.sourceId);
      const version = documents.findVersion(result.versionId ?? "");
      expect(
        version?.state,
        `${key}: ${JSON.stringify(version?.warnings ?? [])}`,
      ).toBe("ACTIVE");
    }

    const withoutIds = ({
      documentId: _documentId,
      versionId: _versionId,
      ...rest
    }: VectorPoint["payload"]) => rest;
    for (const result of results) {
      const key = keyBySourceId.get(result.sourceId);
      const recorded = snapshot.sources.find((source) => source.key === key);
      const versionId = result.versionId ?? "";
      expect(
        (embeddedByVersion.get(versionId) ?? []).map(embeddingTextHash),
        `${key}: textos embebidos`,
      ).toEqual(recorded?.chunks.map((chunk) => chunk.embeddingTextHash));
      expect(
        (upsertedByVersion.get(versionId) ?? []).map((point) =>
          withoutIds(point.payload),
        ),
        `${key}: payloads`,
      ).toEqual(recorded?.chunks.map((chunk) => withoutIds(chunk.payload)));
    }
  });
});
