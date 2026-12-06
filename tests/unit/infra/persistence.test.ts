import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { DiagnosticsRepository } from "../../../src/diagnostics/diagnostics.repository.js";
import { CleanupRepository } from "../../../src/documents/cleanup.repository.js";
import { DocumentRepository } from "../../../src/documents/document.repository.js";
import { InvalidStateTransitionError } from "../../../src/documents/document.types.js";
import { IndexingJobRepository } from "../../../src/documents/indexing-job.repository.js";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../../src/infra/persistence/database.js";
import {
  type Migration,
  migrate,
} from "../../../src/infra/persistence/migrate.js";
import { PersistenceConflictError } from "../../../src/shared/errors.js";
import type { Clock } from "../../../src/shared/shared.types.js";

class MutableClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

const databaseDirectories: string[] = [];

afterEach(() => {
  for (const directory of databaseDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createTestDatabase() {
  const database = openDatabase(":memory:");
  migrate(database);
  return database;
}

function indexingVersion(documentId = randomUUID(), versionId = randomUUID()) {
  return {
    documentId,
    versionId,
    title: "Normativa de matrícula",
    academicYear: "2026-2027",
    description: "Procedimiento académico vigente",
    contentHash: `content-${versionId}`,
  };
}

function indexingJob(
  database: DatabaseConnection,
  documentId = randomUUID(),
  versionId = randomUUID(),
) {
  const sourceId = ensureSource(database, documentId);
  return {
    id: randomUUID(),
    documentId,
    versionId,
    sourceId,
    extractedJson: JSON.stringify({ title: "Matrícula", blocks: [] }),
  };
}

function ensureSource(database: DatabaseConnection, documentId: string) {
  const existing = database
    .prepare<[string], { id: string }>(
      "SELECT id FROM sources WHERE document_id = ?",
    )
    .get(documentId);
  if (existing) {
    return existing.id;
  }
  const id = randomUUID();
  database
    .prepare(
      `
        INSERT INTO sources (
          id, document_id, url, fetch_url, kind, academic_year, audience,
          requires_review, status, consecutive_failures, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'google_sites', '2026-2027', 'guest', 0, 'ok', 0, ?, ?)
      `,
    )
    .run(
      id,
      documentId,
      `https://sites.google.com/view/connectia/${id}`,
      `https://sites.google.com/view/connectia/${id}`,
      "2026-08-16T10:00:00.000Z",
      "2026-08-16T10:00:00.000Z",
    );
  return id;
}

function runConcurrentMigration(
  databasePath: string,
  barrier: SharedArrayBuffer,
): Promise<{ ok: boolean; error?: string }> {
  const databaseModuleUrl = new URL(
    "../../../src/infra/persistence/database.ts",
    import.meta.url,
  ).href;
  const migrateModuleUrl = new URL(
    "../../../src/infra/persistence/migrate.ts",
    import.meta.url,
  ).href;
  const source = `
    import { parentPort, workerData } from "node:worker_threads";
    import { closeDatabase, openDatabase } from ${JSON.stringify(databaseModuleUrl)};
    import { migrate } from ${JSON.stringify(migrateModuleUrl)};

    const barrier = new Int32Array(workerData.barrier);
    let reads = 0;
    const sql = "CREATE TABLE IF NOT EXISTS concurrent_probe (id TEXT PRIMARY KEY);";
    const migration = {
      id: "concurrent_migration",
      get sql() {
        reads += 1;
        if (reads === 2) {
          const arrivals = Atomics.add(barrier, 0, 1) + 1;
          if (arrivals < 2) {
            Atomics.wait(barrier, 0, arrivals, 5_000);
          } else {
            Atomics.notify(barrier, 0);
          }
        }
        return sql;
      },
    };
    const database = openDatabase(workerData.databasePath);
    try {
      migrate(database, [migration]);
      parentPort.postMessage({ ok: true });
    } catch (error) {
      parentPort.postMessage({ ok: false, error: String(error) });
    } finally {
      closeDatabase(database);
    }
  `;

  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL(`data:text/javascript,${encodeURIComponent(source)}`),
      {
        execArgv: ["--import", "tsx"],
        workerData: { databasePath, barrier },
      },
    );
    worker.once("message", resolve);
    worker.once("error", reject);
  });
}

describe("SQLite migrations", () => {
  it("is idempotent and rejects a changed checksum", () => {
    const database = openDatabase(":memory:");
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const first: Migration = {
      id: "test_migration",
      sql: "CREATE TABLE migration_probe (id TEXT PRIMARY KEY);",
    };

    migrate(database, [first], clock);
    migrate(database, [first], clock);

    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS count, applied_at AS appliedAt FROM schema_migrations",
        )
        .get(),
    ).toEqual({ count: 1, appliedAt: "2026-08-16T10:00:00.000Z" });
    expect(() =>
      migrate(database, [
        { ...first, sql: "CREATE TABLE changed_probe (id TEXT PRIMARY KEY);" },
      ]),
    ).toThrow(/checksum/i);

    closeDatabase(database);
  });

  it("rolls back an entire failed migration", () => {
    const database = openDatabase(":memory:");

    expect(() =>
      migrate(database, [
        {
          id: "broken_migration",
          sql: "CREATE TABLE should_rollback (id TEXT); INVALID SQL;",
        },
      ]),
    ).toThrow();

    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'should_rollback'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      database
        .prepare(
          "SELECT id FROM schema_migrations WHERE id = 'broken_migration'",
        )
        .get(),
    ).toBeUndefined();

    closeDatabase(database);
  });

  it("opens file databases with durable connection safeguards", () => {
    const directory = mkdtempSync(join(tmpdir(), "connectia-sqlite-"));
    databaseDirectories.push(directory);
    const database = openDatabase(join(directory, "persistence.sqlite"));

    expect(database.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(database.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(database.pragma("busy_timeout", { simple: true })).toBe(5000);

    closeDatabase(database);
  });

  it("serializes concurrent migration lookup and application", async () => {
    const directory = mkdtempSync(join(tmpdir(), "connectia-migrations-"));
    databaseDirectories.push(directory);
    const databasePath = join(directory, "concurrent.sqlite");
    const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);

    const results = await Promise.all([
      runConcurrentMigration(databasePath, barrier),
      runConcurrentMigration(databasePath, barrier),
    ]);

    expect(results).toEqual([{ ok: true }, { ok: true }]);
    const database = openDatabase(databasePath);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM schema_migrations WHERE id = 'concurrent_migration'",
        )
        .get(),
    ).toEqual({ count: 1 });
    closeDatabase(database);
  });
});

describe("003_guest_teacher_audiences migration", () => {
  it("maps legacy audiences to guest/teacher and keeps indexing jobs", () => {
    const database = openDatabase(":memory:");
    const sql = (name: string) =>
      readFileSync(
        new URL(
          `../../../src/infra/persistence/migrations/${name}.sql`,
          import.meta.url,
        ),
        "utf8",
      );
    migrate(database, [
      { id: "001_initial", sql: sql("001_initial") },
      { id: "002_sources", sql: sql("002_sources") },
    ]);
    const now = "2026-11-29T10:00:00.000Z";
    const insertDocument = database.prepare(
      "INSERT INTO documents (id, title, created_at, updated_at) VALUES (?, 'Doc', ?, ?)",
    );
    const insertSource = database.prepare(
      `
        INSERT INTO sources (
          id, document_id, url, fetch_url, kind, academic_year, audience,
          requires_review, status, consecutive_failures, created_at, updated_at
        ) VALUES (?, ?, 'https://a', ?, 'google_sites', '2026-2027', ?, 0, 'ok', 0, ?, ?)
      `,
    );
    for (const audience of ["externo", "alumno", "profesor"]) {
      insertDocument.run(`doc-${audience}`, now, now);
      insertSource.run(
        `src-${audience}`,
        `doc-${audience}`,
        `https://fetch/${audience}`,
        audience,
        now,
        now,
      );
    }
    database
      .prepare(
        `
          INSERT INTO document_versions (
            id, document_id, academic_year, content_hash, state, created_at, updated_at
          ) VALUES ('v1', 'doc-alumno', '2026-2027', 'hash', 'INDEXING', ?, ?)
        `,
      )
      .run(now, now);
    database
      .prepare(
        `
          INSERT INTO indexing_jobs (
            id, document_id, version_id, source_id, extracted_json, status,
            stage, progress, created_at, updated_at
          ) VALUES ('job', 'doc-alumno', 'v1', 'src-alumno', '{}', 'queued',
            'queued', 0, ?, ?)
        `,
      )
      .run(now, now);

    migrate(database);

    expect(
      database.prepare("SELECT id, audience FROM sources ORDER BY id").all(),
    ).toEqual([
      { id: "src-alumno", audience: "guest" },
      { id: "src-externo", audience: "guest" },
      { id: "src-profesor", audience: "teacher" },
    ]);
    expect(
      database
        .prepare("SELECT id, source_id AS sourceId FROM indexing_jobs")
        .all(),
    ).toEqual([{ id: "job", sourceId: "src-alumno" }]);
    expect(database.pragma("foreign_key_check")).toEqual([]);

    closeDatabase(database);
  });
});

describe("002_sources migration", () => {
  it("migration archives legacy versions and schedules cleanup", () => {
    const database = openDatabase(":memory:");
    const initialSql = readFileSync(
      new URL(
        "../../../src/infra/persistence/migrations/001_initial.sql",
        import.meta.url,
      ),
      "utf8",
    );
    migrate(database, [{ id: "001_initial", sql: initialSql }]);
    const now = "2026-08-16T10:00:00.000Z";
    database
      .prepare(
        "INSERT INTO documents (id, title, description, created_at, updated_at) VALUES ('doc', 'Matrícula', NULL, ?, ?)",
      )
      .run(now, now);
    const insertVersion = database.prepare(
      `
        INSERT INTO document_versions (
          id, document_id, academic_year, content_hash, state, created_at,
          updated_at, archived_at
        ) VALUES (?, 'doc', '2026-2027', ?, ?, ?, ?, ?)
      `,
    );
    for (const state of ["ACTIVE", "READY", "INDEXING", "FAILED"]) {
      insertVersion.run(`v-${state}`, `hash-${state}`, state, now, now, null);
    }
    insertVersion.run("v-ARCHIVED", "hash-ARCHIVED", "ARCHIVED", now, now, now);
    database
      .prepare(
        `
          INSERT INTO indexing_jobs (
            id, document_id, version_id, idempotency_key, request_hash,
            content_hash, temp_file_path, status, stage, progress, attempts,
            created_at, updated_at
          ) VALUES ('job', 'doc', 'v-INDEXING', 'key', 'request', 'hash',
            '/tmp/upload.pdf', 'queued', 'queued', 0, 0, ?, ?)
        `,
      )
      .run(now, now);

    migrate(database);

    expect(
      database
        .prepare("SELECT id, state FROM document_versions ORDER BY id")
        .all(),
    ).toEqual(
      ["ACTIVE", "ARCHIVED", "FAILED", "INDEXING", "READY"].map((state) => ({
        id: `v-${state}`,
        state: "ARCHIVED",
      })),
    );
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM document_versions WHERE archived_at IS NULL",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(
      database
        .prepare(
          "SELECT version_id AS versionId, status FROM vector_cleanup_jobs ORDER BY version_id",
        )
        .all(),
    ).toEqual(
      ["ACTIVE", "FAILED", "INDEXING", "READY"].map((state) => ({
        versionId: `v-${state}`,
        status: "queued",
      })),
    );
    expect(
      database.prepare("SELECT COUNT(*) AS count FROM indexing_jobs").get(),
    ).toEqual({ count: 0 });
    const jobColumns = database
      .prepare<[], { name: string }>("PRAGMA table_info(indexing_jobs)")
      .all()
      .map((column) => column.name);
    expect(jobColumns).toEqual(
      expect.arrayContaining(["source_id", "extracted_json"]),
    );
    expect(jobColumns).not.toEqual(expect.arrayContaining(["idempotency_key"]));
    expect(jobColumns).not.toContain("request_hash");
    expect(jobColumns).not.toContain("temp_file_path");
    expect(
      database
        .prepare(
          "SELECT text_length AS textLength, warnings FROM document_versions WHERE id = 'v-ACTIVE'",
        )
        .get(),
    ).toEqual({ textLength: 0, warnings: "[]" });
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sources'",
        )
        .get(),
    ).toEqual({ name: "sources" });
    expect(database.pragma("foreign_key_check")).toEqual([]);

    closeDatabase(database);
  });

  it("rejects sources outside the allowed kinds, audiences and statuses", () => {
    const database = createTestDatabase();
    const now = "2026-11-29T10:00:00.000Z";
    database
      .prepare(
        "INSERT INTO documents (id, title, created_at, updated_at) VALUES ('doc', 'Matrícula', ?, ?)",
      )
      .run(now, now);
    const insert = (kind: string, audience: string, status: string) =>
      database
        .prepare(
          `
            INSERT INTO sources (
              id, document_id, url, fetch_url, kind, academic_year, audience,
              requires_review, status, consecutive_failures, created_at, updated_at
            ) VALUES (?, 'doc', 'https://a', ?, ?, '2026-2027', ?, 0, ?, 0, ?, ?)
          `,
        )
        .run(randomUUID(), randomUUID(), kind, audience, status, now, now);

    expect(() => insert("pdf", "guest", "ok")).toThrow(/CHECK/);
    expect(() => insert("google_doc", "todos", "ok")).toThrow(/CHECK/);
    expect(() => insert("google_doc", "alumno", "ok")).toThrow(/CHECK/);
    expect(() => insert("google_doc", "guest", "broken")).toThrow(/CHECK/);

    closeDatabase(database);
  });
});

describe("DocumentRepository", () => {
  it("activates exactly one version and queues cleanup in the same transition", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const documentId = randomUUID();
    const versionA = indexingVersion(documentId);
    const versionB = indexingVersion(documentId);

    documents.upsertIndexing(versionA);
    documents.markReady(versionA.versionId);
    documents.activate(documentId, versionA.versionId);
    documents.upsertIndexing(versionB);
    documents.markReady(versionB.versionId);
    documents.activate(documentId, versionB.versionId);

    expect(documents.activeVersionIds()).toEqual([versionB.versionId]);
    expect(documents.findVersion(versionA.versionId)?.state).toBe("ARCHIVED");
    expect(cleanups.findByVersion(versionA.versionId)?.status).toBe("queued");

    closeDatabase(database);
  });

  it("rejects activating a non-ready version without changing the active set", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const active = indexingVersion();
    const indexing = indexingVersion(active.documentId);
    documents.upsertIndexing(active);
    documents.markReady(active.versionId);
    documents.activate(active.documentId, active.versionId);
    documents.upsertIndexing(indexing);

    expect(() =>
      documents.activate(indexing.documentId, indexing.versionId),
    ).toThrow(/READY/);
    expect(documents.activeVersionIds()).toEqual([active.versionId]);

    closeDatabase(database);
  });

  it("archives idempotently and enqueues only one cleanup row", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    documents.markReady(version.versionId);
    documents.activate(version.documentId, version.versionId);

    const archived = documents.archive(version.documentId, version.versionId);
    const archivedAgain = documents.archive(
      version.documentId,
      version.versionId,
    );

    expect(archived.state).toBe("ARCHIVED");
    expect(archivedAgain).toEqual(archived);
    expect(cleanups.list()).toHaveLength(1);

    closeDatabase(database);
  });

  it("builds preview IDs by replacing only the active sibling", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const documentId = randomUUID();
    const current = indexingVersion(documentId);
    const candidate = indexingVersion(documentId);
    const other = indexingVersion();

    for (const version of [current, candidate, other]) {
      documents.upsertIndexing(version);
      documents.markReady(version.versionId);
    }
    documents.activate(current.documentId, current.versionId);
    documents.activate(other.documentId, other.versionId);

    expect(
      documents.previewVersionIds(candidate.documentId, candidate.versionId),
    ).toEqual([candidate.versionId, other.versionId].sort());

    closeDatabase(database);
  });

  it("rejects markReady when another transition wins the guarded update", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const version = indexingVersion();
    new DocumentRepository(database, clock).upsertIndexing(version);
    const racingClock: Clock = {
      now: () => {
        database
          .prepare(
            "UPDATE document_versions SET state = 'ARCHIVED' WHERE id = ?",
          )
          .run(version.versionId);
        return new Date("2026-08-16T10:00:01.000Z");
      },
    };

    expect(() =>
      new DocumentRepository(database, racingClock).markReady(
        version.versionId,
      ),
    ).toThrow(InvalidStateTransitionError);

    closeDatabase(database);
  });

  it("rejects markFailed when another transition wins the guarded update", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const version = indexingVersion();
    new DocumentRepository(database, clock).upsertIndexing(version);
    const racingClock: Clock = {
      now: () => {
        database
          .prepare("UPDATE document_versions SET state = 'READY' WHERE id = ?")
          .run(version.versionId);
        return new Date("2026-08-16T10:00:01.000Z");
      },
    };

    expect(() =>
      new DocumentRepository(database, racingClock).markFailed(
        version.versionId,
      ),
    ).toThrow(InvalidStateTransitionError);

    closeDatabase(database);
  });
});

describe("DocumentRepository source-based versions", () => {
  function seedDocument(database: DatabaseConnection, documentId: string) {
    const now = "2026-11-29T10:00:00.000Z";
    database
      .prepare(
        "INSERT INTO documents (id, title, created_at, updated_at) VALUES (?, 'Horario', ?, ?)",
      )
      .run(documentId, now, now);
  }

  function candidate(documentId: string, textLength = 1500) {
    const versionId = randomUUID();
    return {
      documentId,
      versionId,
      academicYear: "2026-2027",
      contentHash: `hash-${versionId}`,
      textLength,
    };
  }

  it("creates INDEXING versions with text length and empty warnings", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const documentId = randomUUID();
    seedDocument(database, documentId);
    const input = candidate(documentId, 1234);

    const version = documents.createIndexingVersion(input);

    expect(version).toMatchObject({
      id: input.versionId,
      documentId,
      title: "Horario",
      academicYear: "2026-2027",
      contentHash: input.contentHash,
      state: "INDEXING",
      textLength: 1234,
      warnings: [],
    });
    expect(() => documents.createIndexingVersion(input)).toThrow(
      PersistenceConflictError,
    );

    closeDatabase(database);
  });

  it("stores warnings on a version", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const documentId = randomUUID();
    seedDocument(database, documentId);
    const { id } = documents.createIndexingVersion(candidate(documentId));
    const warnings = [
      {
        code: "IMAGE_ONLY_SECTION" as const,
        message: "La sección solo contiene imágenes.",
        section: "Horario",
      },
    ];

    expect(documents.setWarnings(id, warnings).warnings).toEqual(warnings);
    expect(documents.findVersion(id)?.warnings).toEqual(warnings);

    closeDatabase(database);
  });

  it("returns the latest comparable version and lists versions newest first", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const documentId = randomUUID();
    seedDocument(database, documentId);

    expect(documents.latestComparableVersion(documentId)).toBeNull();

    const active = documents.createIndexingVersion(candidate(documentId));
    documents.markReady(active.id);
    documents.activate(documentId, active.id);
    clock.advance(1_000);
    const failed = documents.createIndexingVersion(candidate(documentId));
    documents.markFailed(failed.id);

    expect(documents.latestComparableVersion(documentId)?.id).toBe(active.id);

    clock.advance(1_000);
    const indexing = documents.createIndexingVersion(candidate(documentId));

    expect(documents.latestComparableVersion(documentId)?.id).toBe(indexing.id);
    expect(documents.listVersions(documentId).map((v) => v.id)).toEqual([
      indexing.id,
      failed.id,
      active.id,
    ]);

    closeDatabase(database);
  });

  it("archives the active and candidate versions of a document with cleanup", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const documentId = randomUUID();
    const otherDocumentId = randomUUID();
    seedDocument(database, documentId);
    seedDocument(database, otherDocumentId);
    const active = documents.createIndexingVersion(candidate(documentId));
    documents.markReady(active.id);
    documents.activate(documentId, active.id);
    const ready = documents.createIndexingVersion(candidate(documentId));
    documents.markReady(ready.id);
    const indexing = documents.createIndexingVersion(candidate(documentId));
    const failed = documents.createIndexingVersion(candidate(documentId));
    documents.markFailed(failed.id);
    const other = documents.createIndexingVersion(candidate(otherDocumentId));

    const archived = documents.archiveDocumentVersions(documentId);

    expect(archived.map((version) => version.id).sort()).toEqual(
      [active.id, ready.id, indexing.id].sort(),
    );
    expect(documents.findVersion(active.id)?.state).toBe("ARCHIVED");
    expect(documents.findVersion(ready.id)?.state).toBe("ARCHIVED");
    expect(documents.findVersion(indexing.id)?.state).toBe("ARCHIVED");
    expect(documents.findVersion(failed.id)?.state).toBe("FAILED");
    expect(documents.findVersion(other.id)?.state).toBe("INDEXING");
    expect(
      cleanups
        .list()
        .map((job) => job.versionId)
        .sort(),
    ).toEqual([active.id, ready.id, indexing.id].sort());
    expect(documents.archiveDocumentVersions(documentId)).toEqual([]);

    closeDatabase(database);
  });
});

describe("IndexingJobRepository", () => {
  it("persists the extracted document and source of a job and returns domain names", () => {
    const directory = mkdtempSync(join(tmpdir(), "connectia-jobs-"));
    databaseDirectories.push(directory);
    const databasePath = join(directory, "jobs.sqlite");
    const database = openDatabase(databasePath);
    migrate(database);
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const jobs = new IndexingJobRepository(database, clock);
    const version = indexingVersion();
    new DocumentRepository(database, clock).upsertIndexing(version);
    const input = indexingJob(database, version.documentId, version.versionId);

    jobs.enqueue(input);
    closeDatabase(database);

    const reopenedDatabase = openDatabase(databasePath);
    migrate(reopenedDatabase);
    const enqueued = new IndexingJobRepository(reopenedDatabase, clock).find(
      input.id,
    );

    expect(enqueued).toMatchObject({
      ...input,
      status: "queued",
      stage: "queued",
      progress: 0,
      attempts: 0,
      leaseOwner: null,
      leaseUntil: null,
      errorCode: null,
      errorMessage: null,
    });
    expect(Object.keys(enqueued ?? {})).not.toContain("extracted_json");

    closeDatabase(reopenedDatabase);
  });

  it("rejects a job whose version belongs to another document", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock);
    const first = indexingVersion();
    const second = indexingVersion();
    documents.upsertIndexing(first);
    documents.upsertIndexing(second);

    expect(() =>
      jobs.enqueue(indexingJob(database, first.documentId, second.versionId)),
    ).toThrow(/another document/i);
    expect(
      database.prepare("SELECT id FROM indexing_jobs").get(),
    ).toBeUndefined();

    closeDatabase(database);
  });

  it("leases queued jobs in order and updates progress through completion", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock);
    const firstVersion = indexingVersion();
    const secondVersion = indexingVersion();
    documents.upsertIndexing(firstVersion);
    documents.upsertIndexing(secondVersion);
    const first = jobs.enqueue(
      indexingJob(database, firstVersion.documentId, firstVersion.versionId),
    );
    clock.advance(1);
    jobs.enqueue(
      indexingJob(database, secondVersion.documentId, secondVersion.versionId),
    );

    expect(jobs.leaseNext("worker-a", 30_000)?.id).toBe(first.id);
    jobs.progress(first.id, "worker-a", "embedding", 55);
    jobs.complete(first.id, "worker-a");

    expect(jobs.find(first.id)).toMatchObject({
      status: "completed",
      stage: "completed",
      progress: 100,
      attempts: 1,
      leaseOwner: null,
      leaseUntil: null,
      completedAt: "2026-08-16T10:00:00.001Z",
    });

    closeDatabase(database);
  });

  it("reclaims expired leases but fails jobs at the attempt bound", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock, 2);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const job = jobs.enqueue(
      indexingJob(database, version.documentId, version.versionId),
    );

    jobs.leaseNext("worker-a", 30_000);
    clock.advance(30_001);
    expect(jobs.recoverExpired()).toBe(1);
    expect(jobs.find(job.id)?.status).toBe("queued");

    jobs.leaseNext("worker-b", 30_000);
    clock.advance(30_001);
    expect(jobs.recoverExpired()).toBe(1);
    expect(jobs.find(job.id)).toMatchObject({
      status: "failed",
      attempts: 2,
      errorCode: "ATTEMPT_LIMIT_EXCEEDED",
      leaseOwner: null,
      leaseUntil: null,
    });

    closeDatabase(database);
  });

  it("stores only bounded sanitized failure details", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const job = jobs.enqueue(
      indexingJob(database, version.documentId, version.versionId),
    );

    jobs.leaseNext("worker-a", 1_000);
    const failed = jobs.fail(
      job.id,
      "worker-a",
      "VECTOR STORE\nUNAVAILABLE",
      `Mensaje seguro\n${"x".repeat(600)}`,
    );

    expect(failed.errorCode).toBe("VECTOR_STORE_UNAVAILABLE");
    expect(failed.errorMessage).not.toContain("\n");
    expect(failed.errorMessage).toHaveLength(500);

    closeDatabase(database);
  });

  it("rejects indexing progress from a non-owner", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const job = jobs.enqueue(
      indexingJob(database, version.documentId, version.versionId),
    );
    jobs.leaseNext("worker-a", 1_000);

    expect(() => jobs.progress(job.id, "worker-b", "embedding", 55)).toThrow(
      /lease/i,
    );
    expect(jobs.find(job.id)).toMatchObject({
      status: "processing",
      stage: "queued",
      progress: 0,
      leaseOwner: "worker-a",
    });

    closeDatabase(database);
  });

  it("treats the exact indexing lease deadline as expired", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const job = jobs.enqueue(
      indexingJob(database, version.documentId, version.versionId),
    );
    jobs.leaseNext("worker-a", 1_000);
    clock.advance(1_000);

    expect(() => jobs.complete(job.id, "worker-a")).toThrow(/lease/i);
    expect(jobs.find(job.id)?.status).toBe("processing");

    closeDatabase(database);
  });

  it("fences the previous indexing owner after lease reassignment", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const jobs = new IndexingJobRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const job = jobs.enqueue(
      indexingJob(database, version.documentId, version.versionId),
    );
    jobs.leaseNext("worker-a", 1_000);
    clock.advance(1_001);
    jobs.recoverExpired();
    jobs.leaseNext("worker-b", 1_000);

    expect(() => jobs.complete(job.id, "worker-a")).toThrow(/lease/i);
    expect(jobs.complete(job.id, "worker-b")?.status).toBe("completed");

    closeDatabase(database);
  });
});

describe("CleanupRepository", () => {
  it("leases, reschedules, and completes durable cleanup work", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const cleanup = cleanups.enqueue(version.versionId);

    expect(cleanups.enqueue(version.versionId).id).toBe(cleanup.id);
    expect(cleanups.leaseNext("cleanup-a", 5_000)?.status).toBe("processing");
    cleanups.retry(
      cleanup.id,
      "cleanup-a",
      "VECTOR_STORE_UNAVAILABLE",
      "Reintento seguro",
      2_000,
    );
    expect(cleanups.leaseNext("cleanup-b", 5_000)).toBeUndefined();
    clock.advance(2_001);
    expect(cleanups.leaseNext("cleanup-b", 5_000)?.attempts).toBe(2);
    expect(cleanups.complete(cleanup.id, "cleanup-b")).toBe(true);
    expect(cleanups.findByVersion(version.versionId)).toBeUndefined();

    closeDatabase(database);
  });

  it("recovers an expired cleanup lease", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const cleanup = cleanups.enqueue(version.versionId);
    cleanups.leaseNext("cleanup-a", 5_000);
    clock.advance(5_001);

    expect(cleanups.recoverExpired()).toBe(1);
    expect(cleanups.find(cleanup.id)?.status).toBe("queued");

    closeDatabase(database);
  });

  it("rejects cleanup retry from a non-owner", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const cleanup = cleanups.enqueue(version.versionId);
    cleanups.leaseNext("cleanup-a", 1_000);

    expect(() =>
      cleanups.retry(
        cleanup.id,
        "cleanup-b",
        "VECTOR_STORE_UNAVAILABLE",
        "Reintento seguro",
        10,
      ),
    ).toThrow(/lease/i);
    expect(cleanups.find(cleanup.id)).toMatchObject({
      status: "processing",
      leaseOwner: "cleanup-a",
      attempts: 1,
    });

    closeDatabase(database);
  });

  it("treats the exact cleanup lease deadline as expired", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const cleanup = cleanups.enqueue(version.versionId);
    cleanups.leaseNext("cleanup-a", 1_000);
    clock.advance(1_000);

    expect(() => cleanups.complete(cleanup.id, "cleanup-a")).toThrow(/lease/i);
    expect(cleanups.find(cleanup.id)?.status).toBe("processing");

    closeDatabase(database);
  });

  it("fences the previous cleanup owner after lease reassignment", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const documents = new DocumentRepository(database, clock);
    const cleanups = new CleanupRepository(database, clock);
    const version = indexingVersion();
    documents.upsertIndexing(version);
    const cleanup = cleanups.enqueue(version.versionId);
    cleanups.leaseNext("cleanup-a", 1_000);
    clock.advance(1_001);
    cleanups.recoverExpired();
    cleanups.leaseNext("cleanup-b", 1_000);

    expect(() =>
      cleanups.retry(
        cleanup.id,
        "cleanup-a",
        "VECTOR_STORE_UNAVAILABLE",
        "Reintento seguro",
        10,
      ),
    ).toThrow(/lease/i);
    expect(cleanups.complete(cleanup.id, "cleanup-b")).toBe(true);

    closeDatabase(database);
  });
});

describe("DiagnosticsRepository", () => {
  it("returns domain entries and purges them exactly at expiry", () => {
    const database = createTestDatabase();
    const clock = new MutableClock(new Date("2026-08-16T10:00:00.000Z"));
    const diagnostics = new DiagnosticsRepository(database, clock);
    const entry = diagnostics.insert({
      id: randomUUID(),
      requestId: randomUUID(),
      question: "¿Cuál es el plazo de matrícula?",
      answer: null,
      retrievedChunkIds: ["chunk-2", "chunk-1"],
      expiresAt: "2026-08-17T10:00:00.000Z",
    });

    expect(entry.retrievedChunkIds).toEqual(["chunk-2", "chunk-1"]);
    expect(Object.keys(entry)).not.toContain("retrieved_chunk_ids");
    clock.advance(24 * 60 * 60 * 1000 - 1);
    expect(diagnostics.purgeExpired()).toBe(0);
    clock.advance(1);
    expect(diagnostics.purgeExpired()).toBe(1);
    expect(diagnostics.count()).toBe(0);

    closeDatabase(database);
  });
});
