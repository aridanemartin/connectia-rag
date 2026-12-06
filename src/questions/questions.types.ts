import type { z } from "zod";
import type { ModelProvider } from "../infra/models/models.types.js";
import type { VectorStore } from "../infra/vector-store/vector-store.types.js";
import type { Clock, DiagnosticsRecorder } from "../shared/shared.types.js";
import type { ExtractedLink, SourceStore } from "../sources/sources.types.js";
import type { answerDecisionSchema } from "./answer.schema.js";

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

export interface QuestionResponse {
  status: "found" | "not_found" | "ambiguous";
  answer: string | null;
  citations: Citation[];
}

export interface QuestionServiceDependencies {
  model: Pick<ModelProvider, "embedQuery" | "decide">;
  vectorStore: Pick<VectorStore, "search">;
  sources: Pick<SourceStore, "citationContext">;
  clock: Clock;
  gate: {
    run<T>(operation: () => Promise<T>): Promise<T>;
  };
  topK: number;
  scoreThreshold: number;
  diagnostics?: DiagnosticsRecorder;
}

/** Answers grounded questions; implemented by QuestionService. */
export interface QuestionAnswerer {
  ask(
    question: string,
    allowedVersionIds: string[],
    requestId?: string,
  ): Promise<QuestionResponse>;
}

// ── answer.schema.ts ────────────────────────────────────────────────

export type AnswerDecision = z.infer<typeof answerDecisionSchema>;
