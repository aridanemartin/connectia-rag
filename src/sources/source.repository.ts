import { randomUUID } from "node:crypto";
import type { Audience } from "../access/access.types.js";
import type { DatabaseConnection } from "../infra/persistence/persistence.types.js";
import {
  PersistenceConflictError,
  PersistenceNotFoundError,
} from "../shared/errors.js";
import type { Clock } from "../shared/shared.types.js";
import type {
  CitationContextRow,
  NewSource,
  Source,
  SourceCitationContext,
  SourcePatch,
  SourceRow,
  SourceStore,
} from "./sources.types.js";

const sourceSelect = `
  SELECT
    sources.id,
    sources.document_id,
    sources.url,
    sources.fetch_url,
    sources.kind,
    documents.title,
    sources.academic_year,
    sources.audience,
    sources.requires_review,
    sources.status,
    sources.consecutive_failures,
    sources.last_failure_reason,
    sources.last_checked_at,
    sources.last_success_at,
    sources.created_at,
    sources.updated_at
  FROM sources
  JOIN documents ON documents.id = sources.document_id
`;

function toSource(row: SourceRow): Source {
  return {
    id: row.id,
    documentId: row.document_id,
    url: row.url,
    fetchUrl: row.fetch_url,
    kind: row.kind,
    title: row.title,
    academicYear: row.academic_year,
    audience: row.audience,
    requiresReview: row.requires_review === 1,
    status: row.status,
    consecutiveFailures: row.consecutive_failures,
    lastFailureReason: row.last_failure_reason,
    lastCheckedAt: row.last_checked_at,
    lastSuccessAt: row.last_success_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function isUniqueViolation(error: unknown): boolean {
  const code =
    error instanceof Error && "code" in error ? error.code : undefined;
  return (
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    code === "SQLITE_CONSTRAINT_PRIMARYKEY"
  );
}

/**
 * Sqlite repository for Fuentes: registers a Source together with its
 * Documento, edits it, records Comprobación outcomes, and answers the
 * Source-derived questions of the RAG (which active versions an Audiencia
 * may see, and the URL de origen and check date of cited versions).
 * Key methods: create, update, recordSuccess, recordFailure,
 * recordTransientFailure,
 * activeVersionIdsForAudiences, citationContext.
 */
export class SourceRepository implements SourceStore {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly clock: Clock,
  ) {}

  /**
   * Creates the Documento row and the Source row in one transaction.
   * @throws PersistenceConflictError when `fetchUrl` is already registered.
   */
  create(input: NewSource): Source {
    const id = randomUUID();
    const documentId = randomUUID();
    const insert = this.database.transaction(() => {
      const now = this.clock.now().toISOString();
      this.database
        .prepare(
          `
            INSERT INTO documents (id, title, description, created_at, updated_at)
            VALUES (?, ?, NULL, ?, ?)
          `,
        )
        .run(documentId, input.title, now, now);
      this.database
        .prepare(
          `
            INSERT INTO sources (
              id, document_id, url, fetch_url, kind, academic_year, audience,
              requires_review, status, consecutive_failures, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ok', 0, ?, ?)
          `,
        )
        .run(
          id,
          documentId,
          input.url,
          input.fetchUrl,
          input.kind,
          input.academicYear,
          input.audience,
          input.requiresReview ? 1 : 0,
          now,
          now,
        );
    });
    try {
      insert();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new PersistenceConflictError(
          "A source with the same fetch URL already exists",
        );
      }
      throw error;
    }
    return this.require(id);
  }

  find(id: string): Source | null {
    const row = this.database
      .prepare<[string], SourceRow>(`${sourceSelect} WHERE sources.id = ?`)
      .get(id);
    return row ? toSource(row) : null;
  }

  list(): Source[] {
    return this.database
      .prepare<[], SourceRow>(
        `${sourceSelect} ORDER BY sources.created_at, sources.id`,
      )
      .all()
      .map(toSource);
  }

  /**
   * Applies the given fields; `title` is written to the Documento row.
   * @throws PersistenceNotFoundError for an unknown id.
   * @throws PersistenceConflictError when the new `fetchUrl` is taken.
   */
  update(id: string, patch: SourcePatch): Source {
    const apply = this.database.transaction(() => {
      const current = this.require(id);
      const now = this.clock.now().toISOString();
      if (patch.title !== undefined) {
        this.database
          .prepare(
            "UPDATE documents SET title = ?, updated_at = ? WHERE id = ?",
          )
          .run(patch.title, now, current.documentId);
      }
      this.database
        .prepare(
          `
            UPDATE sources
            SET url = ?, fetch_url = ?, kind = ?, academic_year = ?,
                audience = ?, requires_review = ?, updated_at = ?
            WHERE id = ?
          `,
        )
        .run(
          patch.url ?? current.url,
          patch.fetchUrl ?? current.fetchUrl,
          patch.kind ?? current.kind,
          patch.academicYear ?? current.academicYear,
          patch.audience ?? current.audience,
          (patch.requiresReview ?? current.requiresReview) ? 1 : 0,
          now,
          id,
        );
    });
    try {
      apply();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new PersistenceConflictError(
          "A source with the same fetch URL already exists",
        );
      }
      throw error;
    }
    return this.require(id);
  }

  /**
   * Removes the Source row (and, by cascade, its indexing jobs). The
   * Documento and its versions stay; archive them first.
   */
  delete(id: string): void {
    const result = this.database
      .prepare("DELETE FROM sources WHERE id = ?")
      .run(id);
    if (result.changes !== 1) {
      throw new PersistenceNotFoundError(`Source ${id} was not found`);
    }
  }

  /** Marks a successful Comprobación at `at`, resetting the failure count. */
  recordSuccess(id: string, at: string): Source {
    return this.updateCheckState(
      id,
      `
        UPDATE sources
        SET status = 'ok', consecutive_failures = 0,
            last_failure_reason = NULL, last_checked_at = ?,
            last_success_at = ?, updated_at = ?
        WHERE id = ?
      `,
      [at, at, this.clock.now().toISOString(), id],
    );
  }

  /** Records a failed Comprobación: increments the counter, status `failing`. */
  recordFailure(id: string, reason: string, at: string): Source {
    return this.updateCheckState(
      id,
      `
        UPDATE sources
        SET status = 'failing',
            consecutive_failures = consecutive_failures + 1,
            last_failure_reason = ?, last_checked_at = ?, updated_at = ?
        WHERE id = ?
      `,
      [reason, at, this.clock.now().toISOString(), id],
    );
  }

  /**
   * Records a transient failed Comprobación (server error, timeout,
   * network): status `failing` without touching the failure counter, so
   * transient outages never lead to archiving.
   */
  recordTransientFailure(id: string, reason: string, at: string): Source {
    return this.updateCheckState(
      id,
      `
        UPDATE sources
        SET status = 'failing', last_failure_reason = ?, last_checked_at = ?,
            updated_at = ?
        WHERE id = ?
      `,
      [reason, at, this.clock.now().toISOString(), id],
    );
  }

  /** Sets status `error` (versions archived after persistent failures). */
  markError(id: string): Source {
    return this.updateCheckState(
      id,
      "UPDATE sources SET status = 'error', updated_at = ? WHERE id = ?",
      [this.clock.now().toISOString(), id],
    );
  }

  /**
   * URL de origen (the admin-entered `url`) and last successful check of
   * each given version. Versions without a Source or never successfully
   * checked are omitted.
   */
  citationContext(
    versionIds: readonly string[],
  ): Map<string, SourceCitationContext> {
    const context = new Map<string, SourceCitationContext>();
    if (versionIds.length === 0) {
      return context;
    }
    const rows = this.database
      .prepare<string[], CitationContextRow>(
        `
          SELECT document_versions.id AS version_id, sources.url,
                 sources.last_success_at
          FROM document_versions
          JOIN sources ON sources.document_id = document_versions.document_id
          WHERE document_versions.id IN (${placeholders(versionIds.length)})
            AND sources.last_success_at IS NOT NULL
        `,
      )
      .all(...versionIds);
    for (const row of rows) {
      context.set(row.version_id, {
        sourceUrl: row.url,
        checkedAt: row.last_success_at,
      });
    }
    return context;
  }

  /**
   * Ids of ACTIVE versions whose Source audience is one of `audiences`.
   * Read at question time, so an audience change applies without reindex;
   * versions of documents without a Source are never returned.
   */
  activeVersionIdsForAudiences(audiences: readonly Audience[]): string[] {
    if (audiences.length === 0) {
      return [];
    }
    return this.database
      .prepare<string[], { id: string }>(
        `
          SELECT document_versions.id
          FROM document_versions
          JOIN sources ON sources.document_id = document_versions.document_id
          WHERE document_versions.state = 'ACTIVE'
            AND sources.audience IN (${placeholders(audiences.length)})
          ORDER BY document_versions.id
        `,
      )
      .all(...audiences)
      .map((row) => row.id);
  }

  private updateCheckState(
    id: string,
    sql: string,
    parameters: readonly (string | number)[],
  ): Source {
    const result = this.database.prepare(sql).run(...parameters);
    if (result.changes !== 1) {
      throw new PersistenceNotFoundError(`Source ${id} was not found`);
    }
    return this.require(id);
  }

  private require(id: string): Source {
    const source = this.find(id);
    if (!source) {
      throw new PersistenceNotFoundError(`Source ${id} was not found`);
    }
    return source;
  }
}
