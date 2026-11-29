import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PersistenceConflictError } from "../../src/documents/document.types.js";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../src/persistence/database.js";
import { migrate } from "../../src/persistence/migrate.js";
import { DocumentRepository } from "../../src/persistence/repositories/document.repository.js";
import { SourceRepository } from "../../src/persistence/repositories/source.repository.js";
import type { Clock } from "../../src/shared/clock.js";
import type { Audience, NewSource } from "../../src/sources/sources.types.js";

class MutableClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

function setup() {
  const database = openDatabase(":memory:");
  migrate(database);
  const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
  return {
    database,
    clock,
    sources: new SourceRepository(database, clock),
    documents: new DocumentRepository(database, clock),
  };
}

function newSource(overrides: Partial<NewSource> = {}): NewSource {
  const slug = randomUUID();
  return {
    url: `https://sites.google.com/view/connectia/${slug}`,
    fetchUrl: `https://sites.google.com/view/connectia/${slug}`,
    kind: "google_sites",
    title: "Matrícula Ciclos Formativos",
    academicYear: "2026-2027",
    audience: "externo",
    requiresReview: false,
    ...overrides,
  };
}

function activateVersion(
  documents: DocumentRepository,
  documentId: string,
): string {
  const versionId = randomUUID();
  documents.createIndexingVersion({
    documentId,
    versionId,
    academicYear: "2026-2027",
    contentHash: `hash-${versionId}`,
    textLength: 1500,
  });
  documents.markReady(versionId);
  documents.activate(documentId, versionId);
  return versionId;
}

function withDatabase(
  database: DatabaseConnection,
  run: () => void | Promise<void>,
) {
  return Promise.resolve()
    .then(run)
    .finally(() => closeDatabase(database));
}

describe("SourceRepository", () => {
  it("creates a source with its document and reads it back", () => {
    const { database, sources } = setup();
    return withDatabase(database, () => {
      const created = sources.create(
        newSource({ title: "Horario", audience: "alumno" }),
      );

      expect(created).toMatchObject({
        title: "Horario",
        audience: "alumno",
        kind: "google_sites",
        academicYear: "2026-2027",
        requiresReview: false,
        status: "ok",
        consecutiveFailures: 0,
        lastFailureReason: null,
        lastCheckedAt: null,
        lastSuccessAt: null,
        createdAt: "2026-11-29T10:00:00.000Z",
        updatedAt: "2026-11-29T10:00:00.000Z",
      });
      expect(
        database
          .prepare("SELECT title FROM documents WHERE id = ?")
          .get(created.documentId),
      ).toEqual({ title: "Horario" });
      expect(sources.find(created.id)).toEqual(created);
      expect(sources.find(randomUUID())).toBeNull();
      expect(sources.list()).toEqual([created]);
    });
  });

  it("fetch_url is unique", () => {
    const { database, sources } = setup();
    return withDatabase(database, () => {
      const first = sources.create(newSource());

      expect(() =>
        sources.create(
          newSource({ url: `${first.url}?edit`, fetchUrl: first.fetchUrl }),
        ),
      ).toThrow(PersistenceConflictError);
      expect(sources.list()).toHaveLength(1);
      expect(
        database.prepare("SELECT COUNT(*) AS count FROM documents").get(),
      ).toEqual({ count: 1 });
    });
  });

  it("updates editable fields including the document title", () => {
    const { database, clock, sources } = setup();
    return withDatabase(database, () => {
      const created = sources.create(newSource());
      clock.advance(1_000);

      const updated = sources.update(created.id, {
        title: "Matrícula FP",
        academicYear: "2027-2028",
        requiresReview: true,
      });

      expect(updated).toMatchObject({
        id: created.id,
        title: "Matrícula FP",
        academicYear: "2027-2028",
        requiresReview: true,
        audience: "externo",
        updatedAt: "2026-11-29T10:00:01.000Z",
      });
      expect(sources.find(created.id)).toEqual(updated);
    });
  });

  it("deletes a source", () => {
    const { database, sources } = setup();
    return withDatabase(database, () => {
      const created = sources.create(newSource());

      sources.delete(created.id);

      expect(sources.find(created.id)).toBeNull();
      expect(sources.list()).toEqual([]);
    });
  });

  it("recordFailure increments and recordSuccess resets", () => {
    const { database, sources } = setup();
    return withDatabase(database, () => {
      const created = sources.create(newSource());

      sources.recordFailure(
        created.id,
        "not_found",
        "2026-11-29T11:00:00.000Z",
      );
      const failing = sources.recordFailure(
        created.id,
        "gone",
        "2026-11-29T12:00:00.000Z",
      );

      expect(failing).toMatchObject({
        status: "failing",
        consecutiveFailures: 2,
        lastFailureReason: "gone",
        lastCheckedAt: "2026-11-29T12:00:00.000Z",
        lastSuccessAt: null,
      });

      const recovered = sources.recordSuccess(
        created.id,
        "2026-11-29T13:00:00.000Z",
      );

      expect(recovered).toMatchObject({
        status: "ok",
        consecutiveFailures: 0,
        lastFailureReason: null,
        lastCheckedAt: "2026-11-29T13:00:00.000Z",
        lastSuccessAt: "2026-11-29T13:00:00.000Z",
      });

      expect(sources.markError(created.id).status).toBe("error");
    });
  });

  it("activeVersionIdsForAudiences filters by source audience", () => {
    const { database, sources, documents } = setup();
    return withDatabase(database, () => {
      const audiences: Audience[] = ["externo", "alumno", "profesor"];
      const versionIds = audiences.map((audience) => {
        const source = sources.create(newSource({ audience }));
        return activateVersion(documents, source.documentId);
      });
      const legacyDocumentId = randomUUID();
      documents.upsertIndexing({
        documentId: legacyDocumentId,
        versionId: randomUUID(),
        title: "Documento sin Fuente",
        academicYear: "2026-2027",
        contentHash: "legacy",
      });
      const readyOnly = sources.create(newSource({ audience: "externo" }));
      documents.createIndexingVersion({
        documentId: readyOnly.documentId,
        versionId: randomUUID(),
        academicYear: "2026-2027",
        contentHash: "ready",
        textLength: 10,
      });

      expect(sources.activeVersionIdsForAudiences(["externo"])).toEqual([
        versionIds[0],
      ]);
      expect(
        sources
          .activeVersionIdsForAudiences(["externo", "alumno", "profesor"])
          .sort(),
      ).toEqual([...versionIds].sort());
      expect(sources.activeVersionIdsForAudiences([])).toEqual([]);
    });
  });

  it("audience change applies without reindex", () => {
    const { database, sources, documents } = setup();
    return withDatabase(database, () => {
      const source = sources.create(newSource({ audience: "profesor" }));
      const versionId = activateVersion(documents, source.documentId);

      expect(sources.activeVersionIdsForAudiences(["externo"])).toEqual([]);

      sources.update(source.id, { audience: "externo" });

      expect(sources.activeVersionIdsForAudiences(["externo"])).toEqual([
        versionId,
      ]);
    });
  });

  it("citationContext returns url and last_success_at", () => {
    const { database, sources, documents } = setup();
    return withDatabase(database, () => {
      const checked = sources.create(
        newSource({
          url: "https://docs.google.com/document/d/abc/edit",
          fetchUrl: "https://docs.google.com/document/d/abc/export?format=html",
          kind: "google_doc",
        }),
      );
      const checkedVersion = activateVersion(documents, checked.documentId);
      sources.recordSuccess(checked.id, "2026-11-29T09:30:00.000Z");
      const neverChecked = sources.create(newSource());
      const neverCheckedVersion = activateVersion(
        documents,
        neverChecked.documentId,
      );

      const context = sources.citationContext([
        checkedVersion,
        neverCheckedVersion,
        randomUUID(),
      ]);

      expect([...context.entries()]).toEqual([
        [
          checkedVersion,
          {
            sourceUrl: "https://docs.google.com/document/d/abc/edit",
            checkedAt: "2026-11-29T09:30:00.000Z",
          },
        ],
      ]);
      expect(sources.citationContext([]).size).toBe(0);
    });
  });
});
