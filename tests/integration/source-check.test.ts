import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../src/persistence/database.js";
import { migrate } from "../../src/persistence/migrate.js";
import { DocumentRepository } from "../../src/persistence/repositories/document.repository.js";
import { IndexingJobRepository } from "../../src/persistence/repositories/indexing-job.repository.js";
import { SourceRepository } from "../../src/persistence/repositories/source.repository.js";
import type { Clock } from "../../src/shared/clock.js";
import { contentHashOf } from "../../src/sources/content-hash.js";
import { extractorFor } from "../../src/sources/extractors.js";
import { SafeFetcher } from "../../src/sources/safe-fetcher.js";
import { SourceCheckService } from "../../src/sources/source-check.service.js";
import type { ExtractedDocument } from "../../src/sources/sources.types.js";
import { startFixtureSourceServer } from "../support/fixture-source-server.js";
import type { FixtureSourceServer } from "../support/fixture-source-server.types.js";

class MutableClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

const fixtureHtml = (key: string) =>
  readFile(
    new URL(`../../fixtures/sources/${key}.html`, import.meta.url),
    "utf8",
  );

let fixtureServer: FixtureSourceServer;
const openDatabases: DatabaseConnection[] = [];

beforeEach(async () => {
  fixtureServer = await startFixtureSourceServer();
});

afterEach(async () => {
  await fixtureServer.close();
  for (const database of openDatabases.splice(0)) {
    closeDatabase(database);
  }
});

function setup(
  options: {
    failureArchiveThreshold?: number;
    wrapFetch?: (fetcher: SafeFetcher) => Pick<SafeFetcher, "fetch">;
  } = {},
) {
  const database = openDatabase(":memory:");
  openDatabases.push(database);
  migrate(database);
  const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
  const sources = new SourceRepository(database, clock);
  const documents = new DocumentRepository(database, clock);
  const jobs = new IndexingJobRepository(database, clock);
  const fetcher = new SafeFetcher({
    allowedHosts: ["127.0.0.1"],
    timeoutMs: 5_000,
    maxBytes: 5 * 1024 * 1024,
    allowLocalHttp: true,
  });
  const service = new SourceCheckService({
    database,
    sources,
    documents,
    jobs,
    fetcher: options.wrapFetch ? options.wrapFetch(fetcher) : fetcher,
    clock,
    failureArchiveThreshold: options.failureArchiveThreshold ?? 24,
  });
  const source = sources.create({
    url: "https://sites.google.com/ieselrincon.es/curso-python/inicio",
    fetchUrl: fixtureServer.urlFor("curso-python"),
    kind: "google_sites",
    title: "Curso de Python",
    academicYear: "2026-2027",
    audience: "externo",
    requiresReview: false,
  });
  const jobsOf = (documentId: string) =>
    database
      .prepare<
        [string],
        { id: string; version_id: string; extracted_json: string }
      >(
        "SELECT id, version_id, extracted_json FROM indexing_jobs WHERE document_id = ? ORDER BY created_at, rowid",
      )
      .all(documentId);
  /** Promotes the INDEXING version to ACTIVE, as the worker + policy would. */
  const activate = (versionId: string) => {
    documents.markReady(versionId);
    documents.activate(source.documentId, versionId);
  };
  return {
    database,
    clock,
    sources,
    documents,
    service,
    source,
    jobsOf,
    activate,
  };
}

describe("SourceCheckService", () => {
  it("first check creates a version and job", async () => {
    const { service, source, documents, sources, jobsOf } = setup();

    const result = await service.check(source.id);

    expect(result.outcome).toBe("new_version");
    expect(result.sourceId).toBe(source.id);
    expect(result.reason).toBeNull();
    const versions = documents.listVersions(source.documentId);
    expect(versions).toHaveLength(1);
    const [version] = versions;
    expect(version?.id).toBe(result.versionId);
    expect(version?.state).toBe("INDEXING");
    expect(version?.academicYear).toBe("2026-2027");

    const html = await fixtureHtml("curso-python");
    const expected = extractorFor("google_sites").extract(
      html,
      new URL(source.fetchUrl),
    );
    expect(version?.contentHash).toBe(contentHashOf(expected));
    expect(version?.textLength).toBeGreaterThan(0);

    const jobs = jobsOf(source.documentId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.version_id).toBe(result.versionId);
    const carried = JSON.parse(
      jobs[0]?.extracted_json ?? "{}",
    ) as ExtractedDocument;
    expect(carried).toEqual(expected);

    const checked = sources.find(source.id);
    expect(checked?.status).toBe("ok");
    expect(checked?.lastSuccessAt).toBe("2026-11-29T10:00:00.000Z");
  });

  it("check while a version is INDEXING is in_progress", async () => {
    const { service, source, documents } = setup();
    await service.check(source.id);

    const result = await service.check(source.id);

    expect(result).toEqual({
      sourceId: source.id,
      outcome: "in_progress",
      versionId: documents.listVersions(source.documentId)[0]?.id,
      reason: null,
    });
    expect(documents.listVersions(source.documentId)).toHaveLength(1);
  });

  it("second check with same content is unchanged", async () => {
    const { service, source, documents, jobsOf, activate, clock, sources } =
      setup();
    const first = await service.check(source.id);
    activate(first.versionId as string);
    clock.advance(3_600_000);

    const second = await service.check(source.id);

    expect(second).toEqual({
      sourceId: source.id,
      outcome: "unchanged",
      versionId: first.versionId,
      reason: null,
    });
    expect(documents.listVersions(source.documentId)).toHaveLength(1);
    expect(jobsOf(source.documentId)).toHaveLength(1);
    expect(sources.find(source.id)?.lastSuccessAt).toBe(
      "2026-11-29T11:00:00.000Z",
    );
  });

  it("changed fixture creates a new version", async () => {
    const { service, source, documents, jobsOf, activate } = setup();
    const first = await service.check(source.id);
    activate(first.versionId as string);
    fixtureServer.setResponse("curso-python", {
      status: 200,
      body: await fixtureHtml("curso-ia-big-data"),
    });

    const second = await service.check(source.id);

    expect(second.outcome).toBe("new_version");
    expect(second.versionId).not.toBe(first.versionId);
    const versions = documents.listVersions(source.documentId);
    expect(versions.map((version) => version.state)).toEqual([
      "INDEXING",
      "ACTIVE",
    ]);
    expect(versions[0]?.contentHash).not.toBe(versions[1]?.contentHash);
    expect(jobsOf(source.documentId)).toHaveLength(2);
  });

  it("concurrent check and manual check create one version", async () => {
    const { service, source, documents, jobsOf } = setup();

    const results = await Promise.all([
      service.check(source.id),
      service.check(source.id),
    ]);

    expect(results[0]?.outcome).toBe("new_version");
    expect(["in_progress", "unchanged"]).toContain(results[1]?.outcome);
    expect(documents.listVersions(source.documentId)).toHaveLength(1);
    expect(jobsOf(source.documentId)).toHaveLength(1);
  });

  it("500 keeps active version and does not count toward archive", async () => {
    const { service, source, documents, sources, activate } = setup({
      failureArchiveThreshold: 2,
    });
    const first = await service.check(source.id);
    activate(first.versionId as string);
    fixtureServer.setResponse("curso-python", { status: 500 });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await service.check(source.id);
      expect(result).toEqual({
        sourceId: source.id,
        outcome: "transient_failure",
        versionId: null,
        reason: "server_error",
      });
    }

    const failing = sources.find(source.id);
    expect(failing?.status).toBe("failing");
    expect(failing?.consecutiveFailures).toBe(0);
    expect(failing?.lastFailureReason).toBe("server_error");
    expect(documents.findVersion(first.versionId as string)?.state).toBe(
      "ACTIVE",
    );
  });

  it("24 consecutive 404 archive the active version and mark source error", async () => {
    const { service, source, documents, sources, activate } = setup();
    const first = await service.check(source.id);
    activate(first.versionId as string);
    fixtureServer.setResponse("curso-python", { status: 404 });

    for (let attempt = 1; attempt <= 23; attempt += 1) {
      const result = await service.check(source.id);
      expect(result.outcome).toBe("persistent_failure");
      expect(result.reason).toBe("not_found");
    }
    expect(sources.find(source.id)?.consecutiveFailures).toBe(23);
    expect(sources.find(source.id)?.status).toBe("failing");
    expect(documents.findVersion(first.versionId as string)?.state).toBe(
      "ACTIVE",
    );

    const archived = await service.check(source.id);

    expect(archived).toEqual({
      sourceId: source.id,
      outcome: "archived_after_failures",
      versionId: null,
      reason: "not_found",
    });
    expect(documents.findVersion(first.versionId as string)?.state).toBe(
      "ARCHIVED",
    );
    expect(sources.find(source.id)?.status).toBe("error");

    const after = await service.check(source.id);
    expect(after.outcome).toBe("persistent_failure");
    expect(sources.find(source.id)?.status).toBe("error");
  });

  it("success after failures resets the counter", async () => {
    const { service, source, sources, activate } = setup();
    const first = await service.check(source.id);
    activate(first.versionId as string);
    fixtureServer.setResponse("curso-python", { status: 404 });
    await service.check(source.id);
    await service.check(source.id);
    expect(sources.find(source.id)?.consecutiveFailures).toBe(2);

    fixtureServer.setResponse("curso-python", null);
    const result = await service.check(source.id);

    expect(result.outcome).toBe("unchanged");
    const recovered = sources.find(source.id);
    expect(recovered?.consecutiveFailures).toBe(0);
    expect(recovered?.status).toBe("ok");
    expect(recovered?.lastFailureReason).toBeNull();
  });

  it("checkAll checks every source in order and isolates failures", async () => {
    const { service, source, sources, clock } = setup();
    clock.advance(1_000);
    const missing = sources.create({
      url: "https://sites.google.com/ieselrincon.es/no-existe/inicio",
      fetchUrl: fixtureServer.urlFor("no-existe"),
      kind: "google_sites",
      title: "No existe",
      academicYear: "2026-2027",
      audience: "externo",
      requiresReview: false,
    });

    const results = await service.checkAll();

    expect(results.map((result) => [result.sourceId, result.outcome])).toEqual([
      [source.id, "new_version"],
      [missing.id, "persistent_failure"],
    ]);
  });

  it("checkAll turns an unexpected exception into a transient failure", async () => {
    const { service, source, sources, clock } = setup({
      wrapFetch: (fetcher) => ({
        fetch: async (url, signal) => {
          if (url.pathname === "/boom") {
            throw new Error("boom");
          }
          return fetcher.fetch(url, signal);
        },
      }),
    });
    clock.advance(1_000);
    const broken = sources.create({
      url: "https://sites.google.com/ieselrincon.es/boom/inicio",
      fetchUrl: fixtureServer.urlFor("boom"),
      kind: "google_sites",
      title: "Boom",
      academicYear: "2026-2027",
      audience: "externo",
      requiresReview: false,
    });

    const results = await service.checkAll();

    expect(results).toEqual([
      expect.objectContaining({ sourceId: source.id, outcome: "new_version" }),
      {
        sourceId: broken.id,
        outcome: "transient_failure",
        versionId: null,
        reason: "unexpected_error",
      },
    ]);
  });

  it("checkAll stops when the signal is aborted", async () => {
    const { service } = setup();
    const controller = new AbortController();
    controller.abort();

    await expect(service.checkAll(controller.signal)).resolves.toEqual([]);
  });
});
