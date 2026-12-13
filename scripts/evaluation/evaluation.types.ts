import type { Audience } from "../../src/access/access.types.js";
import type { Chunk } from "../../src/documents/document.types.js";
import type {
  ChatBoundary,
  ModelProvider,
} from "../../src/infra/models/models.types.js";
import type {
  ChunkPayload,
  VectorPoint,
} from "../../src/infra/vector-store/vector-store.types.js";
import type { QuestionResponse } from "../../src/questions/questions.types.js";
import type {
  FetchOutcome,
  FixtureSource,
} from "../../src/sources/sources.types.js";

// ── snapshot.ts ─────────────────────────────────────────────────────

/**
 * Readable side of the recorded embedding snapshot. `vectors.bin` only holds
 * Float32LE numbers; this manifest says what each range of bytes is.
 */
export interface SnapshotManifest {
  formatVersion: 1;
  embeddingModel: string;
  dimensions: number;
  distance: "Cosine";
  recordedAt: string;
  sources: SnapshotSource[];
  questions: SnapshotQuestion[];
}

/** One fixture Source as it was indexed for the snapshot. */
export interface SnapshotSource {
  key: string;
  url: string;
  audience: Audience;
  academicYear: string;
  documentId: string;
  versionId: string;
  contentHash: string;
  chunks: SnapshotChunk[];
}

/** One stored chunk: its Qdrant point and where its vector lives. */
export interface SnapshotChunk {
  pointId: string;
  payload: ChunkPayload;
  /** sha256 (hex) of the chunk's embeddingText, used by the drift guard. */
  embeddingTextHash: string;
  offsetBytes: number;
  lengthFloats: number;
}

/** Query vector of one reference question. */
export interface SnapshotQuestion {
  id: string;
  /** sha256 (hex) of the question text, so a reworded question is detected. */
  textHash: string;
  offsetBytes: number;
  lengthFloats: number;
}

/** A snapshot loaded from disk with accessors over its vectors. */
export interface LoadedSnapshot {
  manifest: SnapshotManifest;
  vectorOf(offsetBytes: number, lengthFloats: number): number[];
  chunkPoints(): VectorPoint[];
  questionVector(id: string): number[];
}

// ── corpus.ts ───────────────────────────────────────────────────────

/** A fixture Source chunked exactly as the IndexingWorker would chunk it. */
export interface ChunkedFixture {
  contentHash: string;
  chunks: Chunk[];
}

// ── reference set (fixtures/evaluations/questions.json) ─────────────

/** Several phrasings of one fact; the answer needs only one of them. */
export interface AnyOfFact {
  anyOf: string[];
}

export type RequiredFact = string | AnyOfFact;

export interface EvaluationQuestion {
  id: string;
  question: string;
  audience: Audience;
  expectedStatus: "found" | "not_found";
  expectedSourceKeys: string[];
  expectedSections: string[];
  /**
   * Facts every answer must state; compared normalized, as substrings. A
   * plain string must appear in the expected section; an `anyOf` fact checks
   * phrasing (e.g. that a deadline has passed) and is met by any alternative.
   */
  requiredFacts: RequiredFact[];
  /** Worst acceptable rank in the retrieval layer; defaults to 3. */
  maxRank?: number;
}

export interface EvaluationQuestionsFile {
  schema: string;
  academicYear: string;
  questions: EvaluationQuestion[];
}

// ── follow-ups (fixtures/evaluations/follow-ups.json) ───────────────

/** A follow-up question and what its standalone rewrite must say. */
export interface FollowUpCase {
  id: string;
  question: string;
  history: Array<{ question: string; answer: string | null }>;
  /** Every fact must appear in the rewrite (normalized substrings). */
  mustInclude: RequiredFact[];
  /** None of these may appear in the rewrite (normalized substrings). */
  mustNotInclude: string[];
}

export interface FollowUpCasesFile {
  schema: string;
  description: string;
  cases: FollowUpCase[];
}

/** Why one rewrite failed its case; empty when it passed. */
export interface RewriteCheck {
  missing: string[];
  forbidden: string[];
}

/** Pass counts of one case across its repetitions. */
export interface FollowUpCaseSummary {
  caseId: string;
  passed: number;
  total: number;
}

export interface FollowUpSummary {
  passRate: number;
  cases: FollowUpCaseSummary[];
  medianDurationMs: number;
  maxDurationMs: number;
}

/** One rewrite of one case, with what it cost. */
export interface RewriteAttempt {
  caseId: string;
  repetition: number;
  /** The rewritten question, or the original when the rewrite failed. */
  rewritten: string;
  /** Set when the call failed or the output was malformed. */
  failure: string | null;
  check: RewriteCheck;
  passed: boolean;
  durationMs: number;
  outputTokens: number | null;
}

// ── drift.ts ────────────────────────────────────────────────────────

/** Everything the snapshot drift guards compare. */
export interface SnapshotDriftInput {
  manifest: SnapshotManifest;
  fixtures: FixtureSource[];
  questions: EvaluationQuestion[];
  chunkOf(source: FixtureSource): ChunkedFixture;
}

// ── audit.ts ────────────────────────────────────────────────────────

/** Outcome of re-fetching one fixture Source from its real URL. */
export interface AuditSourceResult {
  key: string;
  url: string;
  status: "unchanged" | "changed" | "unreachable";
  detail: string | null;
}

/** Drift of the fixtures against the live Sources and production inventory. */
export interface AuditReport {
  manifestSources: number;
  /** Sources registered in production; null when the Admin API was not queried. */
  productionSources: number | null;
  changed: string[];
  missing: string[];
  addedInProduction: string[];
  recordedAt: string;
  ageDays: number;
  sources: AuditSourceResult[];
}

export interface AuditInput {
  manifest: FixtureSource[];
  snapshot: SnapshotManifest;
  fetchPage(source: FixtureSource): Promise<FetchOutcome>;
  /** Lists production Source URLs; null skips the inventory comparison. */
  listProductionUrls: (() => Promise<string[]>) | null;
  now: Date;
}

// ── checks.ts (dictamen A) ──────────────────────────────────────────

/** A chunk the harness put in the model's context. */
export interface InjectedChunk {
  chunkId: string;
  text: string;
}

export const checkFailureCodes = [
  "STATUS",
  "MISSING_FACT",
  "INVENTED_NUMBER",
  "FOREIGN_CITATION",
  "URL_IN_ANSWER",
] as const;
export type CheckFailureCode = (typeof checkFailureCodes)[number];

export interface CheckFailure {
  code: CheckFailureCode;
  detail: string;
}

export interface AnswerChecks {
  passed: boolean;
  failures: CheckFailure[];
}

export interface CheckAnswerInput {
  question: EvaluationQuestion;
  response: QuestionResponse;
  /** Chunk ids the model cited, read from its raw decision. */
  citedChunkIds: string[];
  injected: InjectedChunk[];
  injectedIds: Set<string>;
}

// ── judge.ts (dictamen B) ───────────────────────────────────────────

/** Reference-free verdict: scores in [0, 1] plus the claims it rejected. */
export interface JudgeVerdict {
  faithfulness: number;
  answerRelevancy: number;
  unsupportedClaims: string[];
}

/** What the judge sees. Never the expected answer nor the required facts. */
export interface JudgeInput {
  question: string;
  context: InjectedChunk[];
  answer: string;
  /** Date the generation prompt gave the model, so "ya ha pasado" is judgeable. */
  today: string;
}

export interface JudgeDependencies {
  chat: ChatBoundary;
}

export interface JudgeChatOptions {
  baseUrl: string;
  model: string;
  fetch?: typeof fetch;
}

export interface JudgePromptIdentity {
  version: number;
  hash: string;
}

// ── harness.ts (capa G) ─────────────────────────────────────────────

/** One generation of one question by one model, with its verdicts. */
export interface RepetitionResult {
  status: QuestionResponse["status"] | "error";
  errorCode: string | null;
  checks: AnswerChecks;
  /** Null until the judge pass, and always for not_found questions. */
  judge: JudgeVerdict | null;
  judgeError: string | null;
  answer: string | null;
  citationIds: string[];
  tokens: { input: number | null; output: number | null };
  /** Time of QuestionService.ask only; the judge is never included. */
  latencyMs: number;
  passed: boolean;
}

export interface RunAnswerInput {
  model: Pick<ModelProvider, "decide">;
  question: EvaluationQuestion;
  snapshot: LoadedSnapshot;
}

/** A repetition before the judge pass, with what the judge will need. */
export interface AnswerRun {
  result: RepetitionResult;
  injected: InjectedChunk[];
  today: string;
}

// ── report.ts ───────────────────────────────────────────────────────

/**
 * Everything that changes what a pass means. Two reports are comparable only
 * when their identities are equal.
 */
export interface ReportIdentity {
  /** sha256 of fixtures/evaluations/questions.json. */
  referenceHash: string;
  snapshotVersion: number;
  embeddingModel: string;
  promptVersion: string;
  promptHash: string;
  judgeModel: string;
  judgePromptVersion: number;
  judgePromptHash: string;
  repetitions: number;
  passesRequired: number;
  topK: number;
  scoreThreshold: number;
  faithfulnessThreshold: number;
  relevancyThreshold: number;
  /** The fixed "today" given to the generation prompt. */
  evaluationDate: string;
}

export interface QuestionReport {
  id: string;
  /** Repetitions that passed both verdicts. */
  passed: number;
  /** passed >= passesRequired. */
  verdict: boolean;
  repetitions: RepetitionResult[];
}

export interface ModelSummary {
  questions: number;
  questionsPassed: number;
  repetitions: number;
  repetitionsPassed: number;
  meanLatencyMs: number | null;
  meanFaithfulness: number | null;
  meanRelevancy: number | null;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelReport {
  model: string;
  /** The model the API serves; only it can block a deploy. */
  production: boolean;
  questions: QuestionReport[];
  summary: ModelSummary;
}

export interface EvaluationReport {
  schema: "connectia-evaluation-report/v1";
  recordedAt: string;
  gitSha: string;
  identity: ReportIdentity;
  models: ModelReport[];
}

export interface JudgeThresholds {
  faithfulness: number;
  relevancy: number;
}

export interface QuestionDelta {
  model: string;
  question: string;
  /** Repetitions passed in the base report; null when absent there. */
  before: number | null;
  after: number | null;
}

export interface ReportComparison {
  comparable: boolean;
  /** Identity fields that differ, as "field: base → head". */
  reasons: string[];
  deltas: QuestionDelta[];
  repetitions: number;
}

// ── matrix.ts ───────────────────────────────────────────────────────

export interface MatrixDependencies {
  models: string[];
  productionModel: string;
  questions: EvaluationQuestion[];
  repetitions: number;
  passesRequired: number;
  thresholds: JudgeThresholds;
  judgeModel: string;
  answer(model: string, question: EvaluationQuestion): Promise<AnswerRun>;
  judge(input: JudgeInput): Promise<JudgeVerdict>;
  /** Frees the model's memory (Ollama keep_alive: 0). */
  unload(model: string): Promise<void>;
  log(message: string): void;
}
