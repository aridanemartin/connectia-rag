import { randomUUID } from "node:crypto";
import { PersistenceNotFoundError } from "../shared/errors.js";
import { contentHashOf, normalizedDocumentText } from "./content-hash.js";
import { extractorFor } from "./extractors.js";
import type {
  CheckOutcome,
  CheckResult,
  FetchOutcome,
  Source,
  SourceCheckDependencies,
  SourceChecker,
} from "./sources.types.js";

/**
 * Runs Comprobaciones of Fuentes: downloads a Source, extracts and hashes
 * its content, and either records it as unchanged, creates a new INDEXING
 * version plus its indexing job (in one transaction), or records the failure.
 * Transient failures never count toward archiving; reaching
 * `failureArchiveThreshold` consecutive persistent failures archives the
 * Source's versions and marks it `error`. Calls for the same Source are
 * serialized by an in-memory lock. Key methods: check, checkAll.
 */
export class SourceCheckService implements SourceChecker {
  private readonly locks = new Map<string, Promise<CheckResult>>();

  constructor(private readonly deps: SourceCheckDependencies) {}

  /**
   * Checks one Source, waiting first for any check of it already running.
   * @throws PersistenceNotFoundError for an unknown Source id.
   */
  check(sourceId: string, signal?: AbortSignal): Promise<CheckResult> {
    const previous = this.locks.get(sourceId);
    const run = (previous ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.runCheck(sourceId, signal));
    this.locks.set(sourceId, run);
    const release = () => {
      if (this.locks.get(sourceId) === run) {
        this.locks.delete(sourceId);
      }
    };
    run.then(release, release);
    return run;
  }

  /**
   * Checks every Source sequentially in registration order, stopping before
   * the next Source once `signal` is aborted. Never rejects for a single
   * Source: an unexpected error becomes a `transient_failure` result with
   * reason "unexpected_error".
   */
  async checkAll(signal?: AbortSignal): Promise<CheckResult[]> {
    const results: CheckResult[] = [];
    for (const source of this.deps.sources.list()) {
      if (signal?.aborted) {
        break;
      }
      try {
        results.push(await this.check(source.id, signal));
      } catch {
        results.push({
          sourceId: source.id,
          outcome: "transient_failure",
          versionId: null,
          reason: "unexpected_error",
        });
      }
    }
    return results;
  }

  private async runCheck(
    sourceId: string,
    signal?: AbortSignal,
  ): Promise<CheckResult> {
    const source = this.requireSource(sourceId);
    const latest = this.deps.documents.latestComparableVersion(
      source.documentId,
    );
    if (latest?.state === "INDEXING") {
      return this.result(sourceId, "in_progress", latest.id);
    }

    const fetched = await this.deps.fetcher.fetch(
      new URL(source.fetchUrl),
      signal,
    );
    const at = this.deps.clock.now().toISOString();
    if (fetched.kind === "transient") {
      return this.recordTransient(source, fetched.reason, at);
    }
    if (fetched.kind === "persistent") {
      return this.recordPersistent(source, fetched.reason, at);
    }
    return this.recordFetched(source, fetched, at);
  }

  private recordTransient(
    source: Source,
    reason: string,
    at: string,
  ): CheckResult {
    this.deps.database.transaction(() => {
      this.deps.sources.recordTransientFailure(source.id, reason, at);
      if (source.status === "error") {
        this.deps.sources.markError(source.id);
      }
    })();
    return this.result(source.id, "transient_failure", null, reason);
  }

  private recordPersistent(
    source: Source,
    reason: string,
    at: string,
  ): CheckResult {
    return this.deps.database.transaction((): CheckResult => {
      const updated = this.deps.sources.recordFailure(source.id, reason, at);
      if (source.status === "error") {
        this.deps.sources.markError(source.id);
        return this.result(source.id, "persistent_failure", null, reason);
      }
      if (updated.consecutiveFailures >= this.deps.failureArchiveThreshold) {
        this.deps.documents.archiveDocumentVersions(source.documentId);
        this.deps.sources.markError(source.id);
        return this.result(source.id, "archived_after_failures", null, reason);
      }
      return this.result(source.id, "persistent_failure", null, reason);
    })();
  }

  private recordFetched(
    source: Source,
    fetched: Extract<FetchOutcome, { kind: "ok" }>,
    at: string,
  ): CheckResult {
    const document = extractorFor(source.kind).extract(
      fetched.html,
      fetched.finalUrl,
    );
    const contentHash = contentHashOf(document);
    return this.deps.database.transaction((): CheckResult => {
      const latest = this.deps.documents.latestComparableVersion(
        source.documentId,
      );
      if (latest?.state === "INDEXING") {
        return this.result(source.id, "in_progress", latest.id);
      }
      this.deps.sources.recordSuccess(source.id, at);
      if (latest && latest.contentHash === contentHash) {
        return this.result(source.id, "unchanged", latest.id);
      }
      const versionId = randomUUID();
      this.deps.documents.createIndexingVersion({
        documentId: source.documentId,
        versionId,
        academicYear: source.academicYear,
        contentHash,
        textLength: normalizedDocumentText(document).length,
      });
      this.deps.jobs.enqueue({
        id: randomUUID(),
        documentId: source.documentId,
        versionId,
        sourceId: source.id,
        extractedJson: JSON.stringify(document),
      });
      return this.result(source.id, "new_version", versionId);
    })();
  }

  private requireSource(sourceId: string): Source {
    const source = this.deps.sources.find(sourceId);
    if (!source) {
      throw new PersistenceNotFoundError(`Source ${sourceId} was not found`);
    }
    return source;
  }

  private result(
    sourceId: string,
    outcome: CheckOutcome,
    versionId: string | null,
    reason: string | null = null,
  ): CheckResult {
    return { sourceId, outcome, versionId, reason };
  }
}
