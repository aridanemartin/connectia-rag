import type {
  GroundedPrompt,
  ModelGeneration,
} from "../infra/models/models.types.js";
import { readErrorCode } from "../shared/errors.js";
import { isRecord } from "../shared/guards.js";
import type { Clock } from "../shared/shared.types.js";
import {
  answerDecisionSchema,
  standaloneQuestionSchema,
} from "./answer.schema.js";
import { buildCitations, deduplicateHits } from "./citation.service.js";
import {
  buildGroundingPrompt,
  buildRewritePrompt,
  groundingPromptIdentity,
} from "./prompt.js";
import type {
  AnswerDecision,
  ConversationTurn,
  QuestionAnswerer,
  QuestionResponse,
  QuestionServiceDependencies,
  QuestionTrace,
  TraceOutcome,
  TracePhaseName,
  TraceRun,
} from "./questions.types.js";

const DEFAULT_HISTORY_TURNS = 3;
const QUEUE_ERROR_CODES = new Set([
  "QUESTION_QUEUE_SATURATED",
  "QUESTION_QUEUE_TIMEOUT",
]);
/** Longest text of one turn shown to the rewrite, in characters. */
const MAX_TURN_LENGTH = 1000;

function clip(text: string): string {
  return text.length > MAX_TURN_LENGTH ? text.slice(0, MAX_TURN_LENGTH) : text;
}

/** The latest `limit` turns, each cut to MAX_TURN_LENGTH characters. */
function recentTurns(
  history: readonly ConversationTurn[],
  limit: number,
): ConversationTurn[] {
  return history.slice(-limit).map((turn) => ({
    question: clip(turn.question),
    answer: turn.answer === null ? null : clip(turn.answer),
  }));
}

export type {
  QuestionResponse,
  QuestionServiceDependencies,
} from "./questions.types.js";

function validateQuestion(question: string): string {
  const trimmed = question.trim();
  if (trimmed.length === 0 || trimmed.length > 1000) {
    throw Object.assign(
      new Error("La pregunta debe tener entre 1 y 1000 caracteres."),
      { code: "QUESTION_INVALID" },
    );
  }
  return trimmed;
}

/**
 * A refusal (not_found / ambiguous) never shows an answer or citations, so
 * extra ones are dropped instead of failing the decision: some models
 * (gemma3:12b) always explain why they refuse, which made a well-formed
 * refusal end as MODEL_OUTPUT_INVALID.
 */
function dropRefusalExtras(raw: unknown): unknown {
  if (
    isRecord(raw) &&
    (raw.status === "not_found" || raw.status === "ambiguous")
  ) {
    return { status: raw.status, answer: null, citedChunkIds: [] };
  }
  return raw;
}

function parseAndValidate(
  raw: unknown,
  retrievedIds: Set<string>,
): AnswerDecision {
  const parsed = answerDecisionSchema.safeParse(dropRefusalExtras(raw));
  if (!parsed.success) {
    throw Object.assign(
      new Error("La respuesta del modelo no tiene el formato esperado."),
      { code: "MODEL_OUTPUT_INVALID" },
    );
  }

  const decision = parsed.data;

  if (decision.status === "found") {
    for (const chunkId of decision.citedChunkIds) {
      if (!retrievedIds.has(chunkId)) {
        throw Object.assign(
          new Error(`El modelo citó un chunk no recuperado: ${chunkId}`),
          { code: "MODEL_OUTPUT_INVALID" },
        );
      }
    }
    if (/https?:\/\//iu.test(decision.answer)) {
      throw Object.assign(
        new Error("La respuesta del modelo contiene una URL."),
        {
          code: "MODEL_OUTPUT_INVALID",
        },
      );
    }
  }

  return decision;
}

function formatCanaryDate(clock: Clock): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Atlantic/Canary",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(clock.now());
}

function mapGateError(error: unknown): never {
  const code = readErrorCode(error);
  if (code === "QUEUE_TIMEOUT") {
    throw Object.assign(new Error("La cola de generación ha expirado."), {
      code: "QUESTION_QUEUE_TIMEOUT",
    });
  }
  if (code === "QUEUE_SATURATED") {
    throw Object.assign(new Error("La cola de generación está saturada."), {
      code: "QUESTION_QUEUE_SATURATED",
      retryAfterSeconds:
        isRecord(error) && typeof error.retryAfterSeconds === "number"
          ? error.retryAfterSeconds
          : 1,
    });
  }
  throw error;
}

function errorCodeOf(error: unknown): string {
  return readErrorCode(error) ?? "INTERNAL_ERROR";
}

/**
 * Answers grounded questions: rewrites a follow-up into a standalone question
 * when the client sends earlier turns, embeds it, searches the vector store
 * over allowed versions, has the model decide an answer, validates citations
 * with one blind retry, and records diagnostics. The history only feeds the
 * rewrite; the answering model never sees it. Every question that passes
 * validation also leaves a Trace (prompt version, outcome, per-Phase time and
 * tokens, never any text); a failing trace store never breaks the answer.
 * Key method: ask(...).
 */
export class QuestionService implements QuestionAnswerer {
  private readonly model: QuestionServiceDependencies["model"];
  private readonly vectorStore: QuestionServiceDependencies["vectorStore"];
  private readonly gate: QuestionServiceDependencies["gate"];
  private readonly topK: number;
  private readonly scoreThreshold: number;
  private readonly historyTurns: number;
  private readonly sources: QuestionServiceDependencies["sources"];
  private readonly clock: QuestionServiceDependencies["clock"];
  private readonly diagnostics: QuestionServiceDependencies["diagnostics"];
  private readonly traces: QuestionServiceDependencies["traces"];
  private readonly embeddingModel: string | null;
  private readonly stopwatch: () => number;

  constructor(deps: QuestionServiceDependencies) {
    this.model = deps.model;
    this.vectorStore = deps.vectorStore;
    this.gate = deps.gate;
    this.topK = deps.topK;
    this.scoreThreshold = deps.scoreThreshold;
    this.historyTurns = deps.historyTurns ?? DEFAULT_HISTORY_TURNS;
    this.sources = deps.sources;
    this.clock = deps.clock;
    this.diagnostics = deps.diagnostics;
    this.traces = deps.traces;
    this.embeddingModel = deps.embeddingModel ?? null;
    this.stopwatch = deps.stopwatch ?? (() => performance.now());
  }

  async ask(
    question: string,
    allowedVersionIds: string[],
    requestId?: string,
    history: readonly ConversationTurn[] = [],
  ): Promise<QuestionResponse> {
    const validatedQuestion = validateQuestion(question);
    const run: TraceRun = {
      phases: [],
      retrievedCount: 0,
      citedCount: 0,
      topScore: null,
    };
    let outcome: TraceOutcome = "error";
    let errorCode: string | null = null;
    try {
      const result = await this.answer(
        validatedQuestion,
        recentTurns(history, this.historyTurns),
        allowedVersionIds,
        requestId ?? "auto",
        run,
      );
      outcome = result.status;
      return result;
    } catch (error) {
      errorCode = errorCodeOf(error);
      throw error;
    } finally {
      const prompt = groundingPromptIdentity();
      await this.recordTrace({
        requestId: requestId ?? "auto",
        outcome,
        errorCode,
        promptVersion: prompt.version,
        promptHash: prompt.hash,
        retrievedCount: run.retrievedCount,
        citedCount: run.citedCount,
        topScore: run.topScore,
        phases: run.phases,
      });
    }
  }

  private async answer(
    originalQuestion: string,
    history: ConversationTurn[],
    allowedVersionIds: string[],
    requestId: string,
    run: TraceRun,
  ): Promise<QuestionResponse> {
    const validatedQuestion =
      history.length === 0
        ? originalQuestion
        : await this.rewrite(originalQuestion, history, run);

    const embedStartedAt = this.stopwatch();
    const vector = await this.model.embedQuery(validatedQuestion);
    run.phases.push({
      name: "embed",
      attempt: 1,
      model: this.embeddingModel,
      queueMs: null,
      durationMs: this.stopwatch() - embedStartedAt,
      inputTokens: null,
      outputTokens: null,
    });

    const retrieveStartedAt = this.stopwatch();
    const hits = await this.vectorStore.search(
      vector,
      allowedVersionIds,
      this.topK,
      this.scoreThreshold,
    );
    run.phases.push({
      name: "retrieve",
      attempt: 1,
      model: null,
      queueMs: null,
      durationMs: this.stopwatch() - retrieveStartedAt,
      inputTokens: null,
      outputTokens: null,
    });

    const uniqueHits = hits.length === 0 ? [] : deduplicateHits(hits);
    const retrievedChunkIds = uniqueHits.map((hit) => hit.id);
    run.retrievedCount = uniqueHits.length;
    run.topScore =
      hits.length === 0 ? null : Math.max(...hits.map((hit) => hit.score));

    let result: QuestionResponse;
    if (hits.length === 0) {
      result = { status: "not_found", answer: null, citations: [] };
    } else {
      const prompt: GroundedPrompt = {
        system: buildGroundingPrompt(formatCanaryDate(this.clock)),
        question: validatedQuestion,
        context: uniqueHits.map((hit) => ({
          chunkId: hit.id,
          text: hit.payload.text,
          documentTitle: hit.payload.documentTitle,
          section: hit.payload.section,
        })),
      };

      const retrievedIds = new Set(retrievedChunkIds);
      let decision: AnswerDecision;
      try {
        decision = parseAndValidate(
          await this.generate(prompt, 1, run),
          retrievedIds,
        );
      } catch (error) {
        if (errorCodeOf(error) !== "MODEL_OUTPUT_INVALID") {
          throw error;
        }
        // One blind retry: the same prompt again, relying on sampling.
        decision = parseAndValidate(
          await this.generate(prompt, 2, run),
          retrievedIds,
        );
      }

      if (decision.status === "found") {
        run.citedCount = decision.citedChunkIds.length;
        const citationContext = this.sources.citationContext([
          ...new Set(uniqueHits.map((hit) => hit.payload.versionId)),
        ]);
        result = {
          status: "found",
          answer: decision.answer,
          citations: buildCitations(
            decision.citedChunkIds,
            uniqueHits,
            citationContext,
          ),
        };
      } else {
        result = {
          status: decision.status,
          answer: null,
          citations: [],
        };
      }
    }

    await this.diagnostics
      ?.record({
        requestId,
        question: originalQuestion,
        searchedQuestion:
          validatedQuestion === originalQuestion ? null : validatedQuestion,
        answer: result.answer,
        retrievedChunkIds,
      })
      .catch(() => {
        // Diagnostics must never break question answering
      });

    return result;
  }

  /**
   * Turns a follow-up into a standalone question with the latest turns. A
   * malformed, failed or timed-out rewrite falls back to the original
   * question: answering it without context is no worse than before. Only a
   * saturated or expired generation queue propagates, since the answer would
   * hit the same queue.
   */
  private async rewrite(
    question: string,
    history: ConversationTurn[],
    run: TraceRun,
  ): Promise<string> {
    let output: unknown;
    try {
      output = await this.runPhase("rewrite", 1, run, () =>
        this.model.condense({
          system: buildRewritePrompt(),
          question,
          history,
        }),
      );
    } catch (error) {
      if (QUEUE_ERROR_CODES.has(errorCodeOf(error))) {
        throw error;
      }
      return question;
    }
    const parsed = standaloneQuestionSchema.safeParse(output);
    return parsed.success ? parsed.data.question : question;
  }

  private generate(
    prompt: GroundedPrompt,
    attempt: number,
    run: TraceRun,
  ): Promise<unknown> {
    return this.runPhase("generate", attempt, run, () =>
      this.model.decide(prompt),
    );
  }

  /**
   * Runs one model call through the gate and records it as a Phase,
   * splitting the wait in the gate (queueMs) from the model work (durationMs).
   */
  private async runPhase(
    name: TracePhaseName,
    attempt: number,
    run: TraceRun,
    call: () => Promise<ModelGeneration>,
  ): Promise<unknown> {
    const queuedAt = this.stopwatch();
    let startedAt = queuedAt;
    let finishedAt = queuedAt;
    try {
      const generation = await this.gate.run(async () => {
        startedAt = this.stopwatch();
        const result = await call();
        finishedAt = this.stopwatch();
        return result;
      });
      run.phases.push({
        name,
        attempt,
        model: generation.model,
        queueMs: startedAt - queuedAt,
        durationMs: finishedAt - startedAt,
        inputTokens: generation.inputTokens,
        outputTokens: generation.outputTokens,
      });
      return generation.output;
    } catch (error) {
      mapGateError(error);
    }
  }

  private async recordTrace(trace: QuestionTrace): Promise<void> {
    try {
      await this.traces?.record(trace);
    } catch {
      // Traces must never break question answering
    }
  }
}
