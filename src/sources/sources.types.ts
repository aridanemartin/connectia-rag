import type { DatabaseConnection } from "../persistence/persistence.types.js";
import type { DocumentRepository } from "../persistence/repositories/document.repository.js";
import type { IndexingJobRepository } from "../persistence/repositories/indexing-job.repository.js";
import type { SourceRepository } from "../persistence/repositories/source.repository.js";
import type { Clock } from "../shared/shared.types.js";
import type { SafeFetcher } from "./safe-fetcher.js";
import type { SourceCheckService } from "./source-check.service.js";

export const sourceKinds = ["google_sites", "google_doc"] as const;
export type SourceKind = (typeof sourceKinds)[number];

export const audiences = ["externo", "alumno", "profesor"] as const;
export type Audience = (typeof audiences)[number];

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

/** Non-fatal finding about a Source version that a reviewer should see. */
export interface VersionWarning {
  code:
    | "IMAGE_ONLY_SECTION"
    | "NO_SECTIONS"
    | "TEXT_SHRANK"
    | "ACADEMIC_YEAR_MISMATCH"
    | "REVIEW_REQUIRED";
  message: string;
  section: string | null;
}

/** Facts about a freshly indexed candidate Version used to decide activation. */
export interface ActivationInput {
  requiresReview: boolean;
  sectionCount: number;
  textLength: number;
  activeTextLength: number | null;
  configuredAcademicYear: string;
  detectedAcademicYear: string | null;
}

/** Outcome of the activation policy: activate or hold for review, with warnings. */
export interface ActivationDecision {
  activate: boolean;
  warnings: VersionWarning[];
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

/** Collaborators of the SourceCheckService. */
export interface SourceCheckDependencies {
  /** Used to run version creation and job enqueue in one transaction. */
  database: DatabaseConnection;
  sources: Pick<
    SourceRepository,
    | "find"
    | "list"
    | "recordSuccess"
    | "recordFailure"
    | "recordTransientFailure"
    | "markError"
  >;
  documents: Pick<
    DocumentRepository,
    | "createIndexingVersion"
    | "latestComparableVersion"
    | "archiveDocumentVersions"
  >;
  jobs: Pick<IndexingJobRepository, "enqueue">;
  fetcher: Pick<SafeFetcher, "fetch">;
  clock: Clock;
  /** Consecutive persistent failures that archive the Source's versions. */
  failureArchiveThreshold: number;
}

/** Collaborators of the hourly and on-demand Source scheduler. */
export interface SourceSchedulerDependencies {
  checks: Pick<SourceCheckService, "check" | "checkAll">;
  intervalMs: number;
  clock: Clock;
}
