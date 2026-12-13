import type { Audience } from "../../src/access/access.types.js";
import { visibleAudiences } from "../../src/access/audience.js";
import type {
  GroundedPrompt,
  ModelGeneration,
} from "../../src/infra/models/models.types.js";
import type { SearchHit } from "../../src/infra/vector-store/vector-store.types.js";
import { QuestionService } from "../../src/questions/question.service.js";
import type { QuestionResponse } from "../../src/questions/questions.types.js";
import { readErrorCode } from "../../src/shared/errors.js";
import { isRecord } from "../../src/shared/guards.js";
import { checkAnswer } from "./checks.js";
import type {
  AnswerRun,
  InjectedChunk,
  LoadedSnapshot,
  RunAnswerInput,
} from "./evaluation.types.js";

export const EVAL_TOP_K = 8;
export const EVAL_SCORE_THRESHOLD = 0;
/** Fixed "today" of every generation, so deadline answers are reproducible. */
export const EVAL_NOW = new Date("2026-11-29T10:00:00.000Z");
const CHECKED_AT = EVAL_NOW.toISOString();

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
}

/** The date as the grounding prompt writes it (Atlantic/Canary, dd/mm/yyyy). */
export function todayFor(now: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Atlantic/Canary",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(now);
}

/**
 * The context the generation layer pins for a question: exact cosine ranking
 * of the recorded question vector against the recorded chunk vectors of the
 * Sources its Audience may read, top 8, threshold 0. Same ranking as the
 * retrieval layer gets from Qdrant, without Qdrant or Ollama.
 */
export function pinnedHitsFor(
  snapshot: LoadedSnapshot,
  questionId: string,
  audience: Audience,
  topK = EVAL_TOP_K,
): SearchHit[] {
  const audiences = new Set<Audience>(visibleAudiences(audience));
  const allowed = new Set(
    snapshot.manifest.sources
      .filter((source) => audiences.has(source.audience))
      .map((source) => source.versionId),
  );
  const query = snapshot.questionVector(questionId);
  return snapshot
    .chunkPoints()
    .filter((point) => allowed.has(point.payload.versionId))
    .map((point) => ({
      id: point.id,
      score: cosine(query, point.vector),
      payload: point.payload,
    }))
    .filter((hit) => hit.score >= EVAL_SCORE_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function citedIdsOf(output: unknown): string[] {
  return isRecord(output) && Array.isArray(output.citedChunkIds)
    ? output.citedChunkIds.filter((id): id is string => typeof id === "string")
    : [];
}

function sum(values: Array<number | null>): number | null {
  return values.every((value) => value === null)
    ? null
    : values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

/**
 * Generation layer for one repetition: runs the real QuestionService with a
 * vector store pinned to the recorded chunks, so a failure can only come from
 * generation, then applies dictamen A. The judge (dictamen B) runs later, in
 * its own pass, so its time never counts as generation latency.
 */
export async function runAnswer(input: RunAnswerInput): Promise<AnswerRun> {
  const { question, snapshot } = input;
  const pinned = pinnedHitsFor(snapshot, question.id, question.audience);
  const sourceUrlByVersion = new Map(
    snapshot.manifest.sources.map((source) => [source.versionId, source.url]),
  );
  const generations: ModelGeneration[] = [];

  const service = new QuestionService({
    model: {
      embedQuery: async () => snapshot.questionVector(question.id),
      decide: async (prompt: GroundedPrompt) => {
        const generation = await input.model.decide(prompt);
        generations.push(generation);
        return generation;
      },
      // Evaluation questions are asked without history, so no rewrite runs.
      condense: async () => {
        throw new Error("Las preguntas de evaluación no llevan historial.");
      },
    },
    vectorStore: { search: async () => pinned },
    sources: {
      citationContext: (versionIds) =>
        new Map(
          versionIds.map((versionId) => [
            versionId,
            {
              sourceUrl: sourceUrlByVersion.get(versionId) ?? "",
              checkedAt: CHECKED_AT,
            },
          ]),
        ),
    },
    clock: { now: () => EVAL_NOW },
    gate: { run: (operation) => operation() },
    topK: EVAL_TOP_K,
    scoreThreshold: EVAL_SCORE_THRESHOLD,
  });

  const injected: InjectedChunk[] = pinned.map((hit) => ({
    chunkId: hit.id,
    text: hit.payload.text,
  }));
  const today = todayFor(EVAL_NOW);

  let response: QuestionResponse | null = null;
  let errorCode: string | null = null;
  const startedAt = performance.now();
  try {
    response = await service.ask(question.question, [], `eval-${question.id}`);
  } catch (error) {
    errorCode = readErrorCode(error) ?? "INTERNAL_ERROR";
  }
  const latencyMs = performance.now() - startedAt;

  const citationIds = response ? citedIdsOf(generations.at(-1)?.output) : [];
  const checks = response
    ? checkAnswer({
        question,
        response,
        citedChunkIds: citationIds,
        // The prompt states today's date, so the model may repeat it.
        injected: [...injected, { chunkId: "today", text: today }],
        injectedIds: new Set(injected.map((chunk) => chunk.chunkId)),
      })
    : {
        passed: false,
        failures: [{ code: "STATUS" as const, detail: `error ${errorCode}` }],
      };

  return {
    injected,
    today,
    result: {
      status: response?.status ?? "error",
      errorCode,
      checks,
      judge: null,
      judgeError: null,
      answer: response?.answer ?? null,
      citationIds,
      tokens: {
        input: sum(generations.map((generation) => generation.inputTokens)),
        output: sum(generations.map((generation) => generation.outputTokens)),
      },
      latencyMs,
      passed: false,
    },
  };
}
