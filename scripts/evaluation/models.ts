import type { AppConfig } from "../../src/config/config.types.js";
import { loadConfig } from "../../src/config/env.js";
import { OllamaProvider } from "../../src/infra/models/ollama-provider.js";

/** Embedding model fixed for the snapshot and the whole matrix. */
export const EVAL_EMBEDDING_MODEL = "qwen3-embedding:0.6b";

const PLACEHOLDER_GUEST = "evaluation-guest-token-not-served-anywhere";
const PLACEHOLDER_TEACHER = "evaluation-teacher-token-not-served-anywhere";

/**
 * AppConfig for evaluation scripts. They never serve HTTP, so consumer tokens
 * get placeholders when the environment does not provide them; everything
 * else comes from the environment, then from `overrides`.
 */
export function evalConfig(
  overrides: Record<string, string | undefined> = {},
): AppConfig {
  return loadConfig({
    GUEST_AUTH_TOKEN: PLACEHOLDER_GUEST,
    TEACHER_AUTH_TOKEN: PLACEHOLDER_TEACHER,
    ...process.env,
    OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434",
    OLLAMA_EMBEDDING_MODEL:
      process.env.OLLAMA_EMBEDDING_MODEL ?? EVAL_EMBEDDING_MODEL,
    DEPENDENCY_TIMEOUT_MS: process.env.DEPENDENCY_TIMEOUT_MS ?? "120000",
    GENERATION_TIMEOUT_MS: process.env.GENERATION_TIMEOUT_MS ?? "300000",
    ...overrides,
  });
}

/** The 2×2 matrix; qwen3:8b is the production model (ADR 0005). */
export const DEFAULT_EVAL_CHAT_MODELS = [
  "gemma3:4b",
  "gemma3:12b",
  "qwen3:8b",
  "qwen3:14b",
];

/** Models of the matrix: EVAL_CHAT_MODELS (comma separated) or the 2×2 default. */
export function chatModelsFromEnv(env: NodeJS.ProcessEnv): string[] {
  const listed = (env.EVAL_CHAT_MODELS ?? "")
    .split(",")
    .map((model) => model.trim())
    .filter((model) => model.length > 0);
  return listed.length > 0 ? listed : [...DEFAULT_EVAL_CHAT_MODELS];
}

/** @throws when the judge is one of the models it would grade. */
export function assertJudgeIsNotEvaluated(
  judgeModel: string,
  evaluated: readonly string[],
): void {
  if (evaluated.includes(judgeModel)) {
    throw new Error(
      `El juez (${judgeModel}) no puede ser uno de los modelos evaluados.`,
    );
  }
}

/** Ollama provider whose chat model is `model`; everything else from evalConfig. */
export function providerFor(model: string): OllamaProvider {
  return new OllamaProvider(evalConfig({ OLLAMA_CHAT_MODEL: model }));
}
