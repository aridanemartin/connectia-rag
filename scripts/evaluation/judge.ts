import { createHash } from "node:crypto";
import { ChatOllama } from "@langchain/ollama";
import { z } from "zod";
import type { ChatBoundary } from "../../src/infra/models/models.types.js";
import { parseModelJson } from "../../src/infra/models/ollama-provider.js";
import { isRecord } from "../../src/shared/guards.js";
import type {
  JudgeChatOptions,
  JudgeDependencies,
  JudgeInput,
  JudgePromptIdentity,
  JudgeVerdict,
} from "./evaluation.types.js";

/** Bump whenever JUDGE_PROMPT changes; reports refuse to compare across it. */
export const JUDGE_PROMPT_VERSION = 1;
export const DEFAULT_JUDGE_MODEL = "phi4:14b";

export const JUDGE_PROMPT = `Eres un evaluador estricto de un asistente que responde preguntas sobre documentos institucionales.

Recibes un objeto JSON con:
- "question": la pregunta del usuario.
- "context": los extractos que recibió el asistente, cada uno con "chunkId" y "text".
- "answer": la respuesta del asistente.
- "today": la fecha de hoy que se le dio al asistente.

Evalúa SOLO con esa información. No uses conocimiento externo y no supongas cuál sería la respuesta correcta.

- "faithfulness": fracción (de 0 a 1) de las afirmaciones de la respuesta que están respaldadas por el contexto o se deducen directamente de él y de la fecha de hoy. 1 si todas lo están.
- "answerRelevancy": de 0 a 1, en qué medida la respuesta contesta de forma directa a la pregunta. Penaliza que no conteste o que se desvíe; no penalices que sea breve.
- "unsupportedClaims": lista de las afirmaciones de la respuesta que el contexto no respalda (vacía si no hay).

Devuelve SOLO un objeto JSON con exactamente estas tres claves: "faithfulness", "answerRelevancy", "unsupportedClaims".`;

const score = z.number().transform((value) => Math.min(1, Math.max(0, value)));
const verdictSchema = z.object({
  faithfulness: score,
  answerRelevancy: score,
  unsupportedClaims: z.array(z.string()).default([]),
});

/** Version and template hash of the judge prompt, stored in every report. */
export function judgePromptIdentity(): JudgePromptIdentity {
  return {
    version: JUDGE_PROMPT_VERSION,
    hash: createHash("sha256").update(JUDGE_PROMPT).digest("hex").slice(0, 12),
  };
}

/** Ollama chat client for the judge: temperature 0 and JSON output. */
export function createJudgeChat(options: JudgeChatOptions): ChatBoundary {
  return new ChatOllama({
    baseUrl: options.baseUrl,
    model: options.model,
    temperature: 0,
    format: "json",
    ...(options.fetch ? { fetch: options.fetch } : {}),
  }) as ChatBoundary;
}

/**
 * Dictamen B: asks the judge to score one answer against the question and
 * the injected context only. The input type has no room for the expected
 * answer or the required facts, so the judge can never see them.
 *
 * @throws when the judge does not return both scores.
 */
export async function judgeAnswer(
  deps: JudgeDependencies,
  input: JudgeInput,
): Promise<JudgeVerdict> {
  const result = await deps.chat.invoke([
    ["system", JUDGE_PROMPT],
    [
      "human",
      JSON.stringify({
        question: input.question,
        context: input.context.map((chunk) => ({
          chunkId: chunk.chunkId,
          text: chunk.text,
        })),
        answer: input.answer,
        today: input.today,
      }),
    ],
  ]);
  const content =
    isRecord(result) && typeof result.content === "string"
      ? parseModelJson(result.content)
      : result;
  const parsed = verdictSchema.safeParse(content);
  if (!parsed.success) {
    throw new Error(
      `El juez no devolvió un veredicto válido: ${JSON.stringify(content).slice(0, 200)}`,
    );
  }
  return parsed.data;
}
