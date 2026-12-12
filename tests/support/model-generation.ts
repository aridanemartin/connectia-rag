import type { ModelGeneration } from "../../src/infra/models/models.types.js";

/** Wraps a raw model decision the way ModelProvider.decide returns it. */
export function generation(
  output: unknown,
  overrides: Partial<Omit<ModelGeneration, "output">> = {},
): ModelGeneration {
  return {
    output,
    model: "fake-chat-model",
    inputTokens: null,
    outputTokens: null,
    ...overrides,
  };
}
