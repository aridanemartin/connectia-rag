import type { Clock } from "../shared/shared.types.js";
import { answerDecisionSchema } from "./answer.schema.js";
import { buildCitations, deduplicateHits } from "./citation.service.js";
import { buildGroundingPrompt } from "./prompt.js";
import type {
  AnswerDecision,
  QuestionAnswerer,
  QuestionResponse,
  QuestionServiceDependencies,
} from "./questions.types.js";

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

function parseAndValidate(
  raw: unknown,
  retrievedIds: Set<string>,
): AnswerDecision {
  const parsed = answerDecisionSchema.safeParse(raw);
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
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: string }).code;
    if (code === "QUEUE_TIMEOUT") {
      throw Object.assign(new Error("La cola de generación ha expirado."), {
        code: "QUESTION_QUEUE_TIMEOUT",
      });
    }
    if (code === "QUEUE_SATURATED") {
      throw Object.assign(new Error("La cola de generación está saturada."), {
        code: "QUESTION_QUEUE_SATURATED",
        retryAfterSeconds:
          (error as { retryAfterSeconds?: number }).retryAfterSeconds ?? 1,
      });
    }
  }
  throw error;
}

/**
 * Answers grounded questions: embeds the query, searches the vector store
 * over allowed versions, has the model decide an answer, validates citations
 * with one repair attempt, and records diagnostics. Key method: ask(...).
 */
export class QuestionService implements QuestionAnswerer {
  private readonly model: QuestionServiceDependencies["model"];
  private readonly vectorStore: QuestionServiceDependencies["vectorStore"];
  private readonly gate: QuestionServiceDependencies["gate"];
  private readonly topK: number;
  private readonly scoreThreshold: number;
  private readonly sources: QuestionServiceDependencies["sources"];
  private readonly clock: QuestionServiceDependencies["clock"];
  private readonly diagnostics: QuestionServiceDependencies["diagnostics"];

  constructor(deps: QuestionServiceDependencies) {
    this.model = deps.model;
    this.vectorStore = deps.vectorStore;
    this.gate = deps.gate;
    this.topK = deps.topK;
    this.scoreThreshold = deps.scoreThreshold;
    this.sources = deps.sources;
    this.clock = deps.clock;
    this.diagnostics = deps.diagnostics;
  }

  async ask(
    question: string,
    allowedVersionIds: string[],
    requestId?: string,
  ): Promise<QuestionResponse> {
    const validatedQuestion = validateQuestion(question);

    const vector = await this.model.embedQuery(validatedQuestion);

    const hits = await this.vectorStore.search(
      vector,
      allowedVersionIds,
      this.topK,
      this.scoreThreshold,
    );

    const uniqueHits = hits.length === 0 ? [] : deduplicateHits(hits);
    const retrievedChunkIds = uniqueHits.map((hit) => hit.id);

    let result: QuestionResponse;
    if (hits.length === 0) {
      result = { status: "not_found", answer: null, citations: [] };
    } else {
      const context = uniqueHits.map((hit) => ({
        chunkId: hit.id,
        text: hit.payload.text,
        documentTitle: hit.payload.documentTitle,
        section: hit.payload.section,
      }));

      const system = buildGroundingPrompt(formatCanaryDate(this.clock));
      let rawDecision: unknown;
      try {
        rawDecision = await this.gate.run(async () => {
          return this.model.decide({
            system,
            question: validatedQuestion,
            context,
          });
        });
      } catch (error) {
        mapGateError(error);
      }

      const retrievedIds = new Set(uniqueHits.map((h) => h.id));
      let decision: AnswerDecision;
      try {
        decision = parseAndValidate(rawDecision, retrievedIds);
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error as { code: string }).code === "MODEL_OUTPUT_INVALID"
        ) {
          // One repair attempt
          let retryDecision: unknown;
          try {
            retryDecision = await this.gate.run(async () => {
              return this.model.decide({
                system,
                question: validatedQuestion,
                context,
              });
            });
          } catch (gateError) {
            mapGateError(gateError);
          }
          decision = parseAndValidate(retryDecision, retrievedIds);
        } else {
          throw error;
        }
      }

      if (decision.status === "found") {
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
        requestId: requestId ?? "auto",
        question: validatedQuestion,
        answer: result.answer,
        retrievedChunkIds,
      })
      .catch(() => {
        // Diagnostics must never break question answering
      });

    return result;
  }
}
