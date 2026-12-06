// ── model-provider.ts ───────────────────────────────────────────────

export interface GroundedPrompt {
  system: string;
  question: string;
  context: ReadonlyArray<{
    chunkId: string;
    text: string;
    documentTitle: string;
    section: string;
  }>;
}

export interface ModelHealth {
  ollama: boolean;
  chat: boolean;
  embeddings: boolean;
  dimensions: number;
}

export interface ModelProvider {
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
  decide(input: GroundedPrompt): Promise<unknown>;
  health(): Promise<ModelHealth>;
}

// ── ollama-provider.ts ──────────────────────────────────────────────

export interface ChatBoundary {
  invoke(input: unknown): Promise<unknown>;
}

export interface EmbeddingsBoundary {
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

/**
 * Overrides for OllamaProvider. `fetch` is wrapped with the dependency
 * deadline for health probes and embeddings, and with the generation deadline
 * for chat; `chat` and `embeddings` default to LangChain clients built on it.
 */
export interface OllamaProviderDependencies {
  fetch: typeof fetch;
  chat?: ChatBoundary;
  embeddings?: EmbeddingsBoundary;
}

export interface ResolvedOllamaDependencies {
  fetch: typeof fetch;
  chat: ChatBoundary;
  embeddings: EmbeddingsBoundary;
}

// ── generation-gate.ts ──────────────────────────────────────────────

export interface GenerationGateConfig {
  concurrency: number;
  maxQueued: number;
  timeoutMs: number;
}

export interface GenerationGateStats {
  active: number;
  queued: number;
  capacity: number;
}

/** Bounds concurrent model generation; implemented by GenerationGate. */
export interface GenerationLimiter {
  run<T>(operation: () => Promise<T>): Promise<T>;
  stats(): GenerationGateStats;
}
