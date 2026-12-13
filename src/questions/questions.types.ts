import type { z } from "zod";
import type { ModelProvider } from "../infra/models/models.types.js";
import type { VectorStore } from "../infra/vector-store/vector-store.types.js";
import type { Clock, DiagnosticsRecorder } from "../shared/shared.types.js";
import type { ExtractedLink, SourceStore } from "../sources/sources.types.js";
import type {
  answerDecisionSchema,
  standaloneQuestionSchema,
} from "./answer.schema.js";

// ── citation.service.ts ─────────────────────────────────────────────

export interface Citation {
  documentId: string;
  versionId: string;
  documentTitle: string;
  section: string;
  sectionPath: string[];
  academicYear: string;
  excerpt: string;
  sourceUrl: string;
  links: ExtractedLink[];
  checkedAt: string;
}

// ── question.service.ts ─────────────────────────────────────────────

/**
 * One earlier exchange of the same conversation, sent by the client so a
 * follow-up ("¿y ese curso?") can be rewritten into a standalone question.
 * It is only used to rewrite the question, never as evidence for an answer.
 */
export interface ConversationTurn {
  question: string;
  /** null when that turn ended without an answer (not_found, ambiguous). */
  answer: string | null;
}

export interface QuestionResponse {
  status: "found" | "not_found" | "ambiguous";
  answer: string | null;
  citations: Citation[];
}

export interface QuestionServiceDependencies {
  model: Pick<ModelProvider, "embedQuery" | "decide" | "condense">;
  vectorStore: Pick<VectorStore, "search">;
  sources: Pick<SourceStore, "citationContext">;
  clock: Clock;
  gate: {
    run<T>(operation: () => Promise<T>): Promise<T>;
  };
  topK: number;
  scoreThreshold: number;
  /** How many of the latest turns the rewrite sees; defaults to 3. */
  historyTurns?: number;
  diagnostics?: DiagnosticsRecorder;
  /** Receives one Trace per answered or failed question. */
  traces?: TraceRecorder;
  /** Name of the embedding model, stamped on the embed Phase. */
  embeddingModel?: string;
  /** Monotonic milliseconds; defaults to performance.now. */
  stopwatch?: () => number;
}

// ── traces ──────────────────────────────────────────────────────────

export type TracePhaseName = "rewrite" | "embed" | "retrieve" | "generate";

/** What one Phase used and cost; never any question or answer text. */
export interface TracePhase {
  name: TracePhaseName;
  /** 1 for the first generation, 2 for its retry; always 1 otherwise. */
  attempt: number;
  model: string | null;
  /** Wait in the generation gate before the GPU work; null outside it. */
  queueMs: number | null;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

export type TraceOutcome = QuestionResponse["status"] | "error";

/** How one question was answered: attribution, outcome and Phase costs. */
export interface QuestionTrace {
  requestId: string;
  outcome: TraceOutcome;
  errorCode: string | null;
  promptVersion: string;
  promptHash: string;
  retrievedCount: number;
  citedCount: number;
  topScore: number | null;
  phases: TracePhase[];
}

/** Mutable accumulator filled while a question is being answered. */
export interface TraceRun {
  phases: TracePhase[];
  retrievedCount: number;
  citedCount: number;
  topScore: number | null;
}

/** A stored Trace with the moment it was recorded. */
export interface RecordedTrace extends QuestionTrace {
  recordedAt: string;
}

// ── trace.repository.ts ─────────────────────────────────────────────

export interface QuestionTraceRow {
  id: string;
  request_id: string;
  outcome: TraceOutcome;
  error_code: string | null;
  prompt_version: string;
  prompt_hash: string;
  retrieved_count: number;
  cited_count: number;
  top_score: number | null;
  recorded_at: string;
}

export interface TracePhaseRow {
  trace_id: string;
  position: number;
  name: TracePhaseName;
  attempt: number;
  model: string | null;
  queue_ms: number | null;
  duration_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
}

/** Stores Traces; implemented by TraceRepository. */
export interface TraceRecorder {
  record(trace: QuestionTrace): void | Promise<void>;
}

/** Stores and reads back Traces; implemented by TraceRepository. */
export interface TraceStore extends TraceRecorder {
  listRecent(limit: number): RecordedTrace[];
}

/** Answers grounded questions; implemented by QuestionService. */
export interface QuestionAnswerer {
  ask(
    question: string,
    allowedVersionIds: string[],
    requestId?: string,
    history?: readonly ConversationTurn[],
  ): Promise<QuestionResponse>;
}

// ── prompt.ts ───────────────────────────────────────────────────────

export interface PromptIdentity {
  version: string;
  hash: string;
}

// ── answer.schema.ts ────────────────────────────────────────────────

export type AnswerDecision = z.infer<typeof answerDecisionSchema>;

export type StandaloneQuestion = z.infer<typeof standaloneQuestionSchema>;
