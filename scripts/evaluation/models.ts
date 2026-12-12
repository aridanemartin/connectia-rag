import type { AppConfig } from "../../src/config/config.types.js";
import { loadConfig } from "../../src/config/env.js";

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
