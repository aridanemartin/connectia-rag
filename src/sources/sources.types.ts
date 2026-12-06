import type { Audience } from "../access/access.types.js";
import type { DatabaseConnection } from "../infra/persistence/persistence.types.js";
import type { Clock } from "../shared/shared.types.js";

export const sourceKinds = ["google_sites", "google_doc"] as const;
export type SourceKind = (typeof sourceKinds)[number];

/** Entry of fixtures/sources/manifest.json: one recorded real Source. */
export interface FixtureSource {
  key: string;
  url: string;
  kind: SourceKind;
  title: string;
  academicYear: string;
  audience: Audience;
}

/** Hyperlink found inside an extracted block, with an absolute URL. */
export interface ExtractedLink {
  text: string;
  url: string;
}

/** One ordered unit of page content (heading, paragraph, list item or image). */
export interface ExtractedBlock {
  kind: "heading" | "paragraph" | "list_item" | "image";
  /** 1-6 for headings, null otherwise. */
  level: number | null;
  /** Visible text; for images, the alt text or "". */
  text: string;
  /** Absolute URLs of the links contained in the block. */
  links: ExtractedLink[];
}

/** Main content of a Source page as an ordered list of blocks. */
export interface ExtractedDocument {
  title: string;
  blocks: ExtractedBlock[];
}

/** Turns the raw HTML of one kind of Source into an ExtractedDocument. */
export interface SourceExtractor {
  readonly kind: SourceKind;
  extract(html: string, pageUrl: URL): ExtractedDocument;
}

/** Run of inline text (with its links) read from one HTML element. */
export interface Segment {
  text: string;
  links: ExtractedLink[];
}

/** Settings of the SafeFetcher, a subset of AppConfig. */
export interface SafeFetcherConfig {
  /** Exact hosts or `*.suffix` wildcards (subdomains only). */
  allowedHosts: string[];
  /** Budget for the whole fetch, including redirects and body read. */
  timeoutMs: number;
  maxBytes: number;
  /** Test-only: permits plain `http://127.0.0.1:<port>`. */
  allowLocalHttp: boolean;
}

/** Resolves a hostname to all its addresses (defaults to dns.promises.lookup). */
export type LookupFn = (
  hostname: string,
) => Promise<{ address: string; family: number }[]>;

export type TransientFetchReason = "server_error" | "timeout" | "network";

export type PersistentFetchReason =
  | "not_found"
  | "gone"
  | "login"
  | "host_not_allowed"
  | "too_many_redirects"
  | "too_large"
  | "not_html";

/** Result of fetching a Source URL: the HTML, or a classified failure. */
export type FetchOutcome =
  | { kind: "ok"; finalUrl: URL; html: string }
  | { kind: "transient"; reason: TransientFetchReason }
  | { kind: "persistent"; reason: PersistentFetchReason };

export const sourceStatuses = ["ok", "failing", "error"] as const;
/** `failing` while Comprobaciones fail, `error` once its versions were archived. */
export type SourceStatus = (typeof sourceStatuses)[number];

/** A registered Fuente with its Documento title and Comprobación state. */
export interface Source {
  id: string;
  documentId: string;
  /** URL as entered by the admin; shown as URL de origen in citations. */
  url: string;
  /** Normalized URL actually downloaded (e.g. a Google Doc export URL). */
  fetchUrl: string;
  kind: SourceKind;
  title: string;
  academicYear: string;
  audience: Audience;
  requiresReview: boolean;
  status: SourceStatus;
  consecutiveFailures: number;
  lastFailureReason: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Fields needed to register a Source (its Documento is created with it). */
export interface NewSource {
  url: string;
  fetchUrl: string;
  kind: SourceKind;
  title: string;
  academicYear: string;
  audience: Audience;
  requiresReview: boolean;
}

/** Admin-editable fields of a Source; omitted fields stay unchanged. */
export type SourcePatch = Partial<NewSource>;

/** Citation data of a version: its URL de origen and last successful check. */
export interface SourceCitationContext {
  sourceUrl: string;
  checkedAt: string;
}

export const checkOutcomes = [
  "unchanged",
  "new_version",
  "in_progress",
  "transient_failure",
  "persistent_failure",
  "archived_after_failures",
] as const;
/** What one Comprobación of a Source concluded. */
export type CheckOutcome = (typeof checkOutcomes)[number];

/** Result of one Comprobación of a Source. */
export interface CheckResult {
  sourceId: string;
  outcome: CheckOutcome;
  /** New version (`new_version`), compared one (`unchanged`) or INDEXING one (`in_progress`). */
  versionId: string | null;
  /** Fetch failure reason, or "unexpected_error"; null on success. */
  reason: string | null;
}

// ── Persistence of Fuentes ──────────────────────────────────────────

/** Stores Fuentes and their Comprobación state; implemented by SourceRepository. */
export interface SourceStore {
  create(input: NewSource): Source;
  find(id: string): Source | null;
  list(): Source[];
  update(id: string, patch: SourcePatch): Source;
  delete(id: string): void;
  recordSuccess(id: string, at: string): Source;
  recordFailure(id: string, reason: string, at: string): Source;
  recordTransientFailure(id: string, reason: string, at: string): Source;
  markError(id: string): Source;
  citationContext(
    versionIds: readonly string[],
  ): Map<string, SourceCitationContext>;
  activeVersionIdsForAudiences(audiences: readonly Audience[]): string[];
}

export interface SourceRow {
  id: string;
  document_id: string;
  url: string;
  fetch_url: string;
  kind: SourceKind;
  title: string;
  academic_year: string;
  audience: Audience;
  requires_review: number;
  status: SourceStatus;
  consecutive_failures: number;
  last_failure_reason: string | null;
  last_checked_at: string | null;
  last_success_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CitationContextRow {
  version_id: string;
  url: string;
  last_success_at: string;
}

// ── Ports towards documents/ (implemented by its repositories) ──────

/** What a Comprobación needs to know about the latest Versión of a Documento. */
export interface ComparableVersion {
  id: string;
  contentHash: string;
  state: string;
}

/** A new Versión created by a Comprobación that detected changed text. */
export interface NewIndexingVersion {
  documentId: string;
  versionId: string;
  academicYear: string;
  contentHash: string;
  textLength: number;
}

/** Versiones of the Documento behind a Fuente, as seen by a Comprobación. */
export interface VersionRegistry {
  latestComparableVersion(documentId: string): ComparableVersion | null;
  createIndexingVersion(input: NewIndexingVersion): unknown;
  archiveDocumentVersions(documentId: string): unknown;
}

/** Extracted text handed over to documents/ for indexing. */
export interface EnqueueIndexingJobInput {
  id: string;
  documentId: string;
  versionId: string;
  sourceId: string;
  /** `JSON.stringify` of the ExtractedDocument to index. */
  extractedJson: string;
}

/** Queue that receives the extracted text of a new Versión. */
export interface IndexingQueue {
  enqueue(input: EnqueueIndexingJobInput): unknown;
}

// ── Comprobaciones ──────────────────────────────────────────────────

/** Fetches a Source URL safely; implemented by SafeFetcher. */
export interface SourceFetcher {
  fetch(url: URL, signal?: AbortSignal): Promise<FetchOutcome>;
}

/** Runs Comprobaciones; implemented by SourceCheckService. */
export interface SourceChecker {
  check(sourceId: string, signal?: AbortSignal): Promise<CheckResult>;
  checkAll(signal?: AbortSignal): Promise<CheckResult[]>;
}

/** Hourly and on-demand Comprobaciones; implemented by SourceScheduler. */
export interface SourceSchedule {
  start(signal: AbortSignal): Promise<void>;
  trigger(sourceId: string): void;
}

/** Collaborators of the SourceCheckService. */
export interface SourceCheckDependencies {
  /** Used to run version creation and job enqueue in one transaction. */
  database: DatabaseConnection;
  sources: Pick<
    SourceStore,
    | "find"
    | "list"
    | "recordSuccess"
    | "recordFailure"
    | "recordTransientFailure"
    | "markError"
  >;
  documents: VersionRegistry;
  jobs: IndexingQueue;
  fetcher: SourceFetcher;
  clock: Clock;
  /** Consecutive persistent failures that archive the Source's versions. */
  failureArchiveThreshold: number;
}

/** Collaborators of the hourly and on-demand Source scheduler. */
export interface SourceSchedulerDependencies {
  checks: SourceChecker;
  intervalMs: number;
  clock: Clock;
}
