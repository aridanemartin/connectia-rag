import { ChatOllama, OllamaEmbeddings } from "@langchain/ollama";
import type { AppConfig } from "../../config/config.types.js";
import { isRecord } from "../../shared/guards.js";
import type {
  ChatBoundary,
  CondensePrompt,
  EmbeddingsBoundary,
  GroundedPrompt,
  ModelGeneration,
  ModelHealth,
  ModelProvider,
  OllamaProviderDependencies,
  ResolvedOllamaDependencies,
} from "./models.types.js";

export type { ChatBoundary, EmbeddingsBoundary, OllamaProviderDependencies };

/**
 * Extracts a JSON value from a chat model's raw text response.
 *
 * Chat models routinely wrap JSON in a Markdown code fence (```json ... ```)
 * even when instructed to return only the JSON body. Strips a single
 * surrounding fence if present, then parses. Returns the original string
 * unchanged when it isn't valid JSON, so the caller's schema validation
 * fails with its own typed error instead of a raw SyntaxError.
 */
export function parseModelJson(content: string): unknown {
  const fenced = content.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1] : content.trim();
  try {
    return JSON.parse(candidate);
  } catch {
    return content;
  }
}

function readModelOutput(result: unknown): unknown {
  // A record without `content` must be returned untouched, so the presence
  // check stays even though `isRecord` already allows reading the property.
  if (!isRecord(result) || !("content" in result)) {
    return result;
  }
  const { content } = result;
  return typeof content === "string" ? parseModelJson(content) : content;
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Reads LangChain's `usage_metadata`; counts are null when absent. */
function readTokenUsage(result: unknown): {
  inputTokens: number | null;
  outputTokens: number | null;
} {
  const usage = isRecord(result) ? result.usage_metadata : undefined;
  if (!isRecord(usage)) {
    return { inputTokens: null, outputTokens: null };
  }
  return {
    inputTokens: tokenCount(usage.input_tokens),
    outputTokens: tokenCount(usage.output_tokens),
  };
}

function unavailableHealth(): ModelHealth {
  return {
    ollama: false,
    chat: false,
    embeddings: false,
    dimensions: 0,
  };
}

function withTrackedBody(response: Response, finish: () => void): Response {
  if (!response.body) {
    finish();
    return response;
  }

  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(chunk.value);
        }
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason);
    },
  });
  const tracked = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperties(tracked, {
    url: { value: response.url },
    redirected: { value: response.redirected },
    type: { value: response.type },
  });
  return tracked;
}

function withTimeout(baseFetch: typeof fetch, timeoutMs: number): typeof fetch {
  return async (input, init) => {
    const timeoutController = new AbortController();
    const inputSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = inputSignal
      ? AbortSignal.any([inputSignal, timeoutController.signal])
      : timeoutController.signal;
    const timeout = setTimeout(() => timeoutController.abort(), timeoutMs);
    let finished = false;
    const finish = () => {
      if (!finished) {
        finished = true;
        clearTimeout(timeout);
      }
    };

    try {
      const response = await baseFetch(input, { ...init, signal });
      return withTrackedBody(response, finish);
    } catch (error) {
      finish();
      throw error;
    }
  };
}

function readModelTags(value: unknown): Set<string> | undefined {
  if (!isRecord(value) || !Array.isArray(value.models)) {
    return undefined;
  }

  const tags = new Set<string>();
  for (const model of value.models) {
    if (!isRecord(model)) {
      return undefined;
    }
    if (typeof model.name === "string") {
      tags.add(model.name);
    }
    if (typeof model.model === "string") {
      tags.add(model.model);
    }
  }
  return tags;
}

/**
 * ModelProvider backed by Ollama: embeds documents and queries, runs chat
 * decisions and follow-up rewrites with a timeout-bounded fetch, and probes
 * model health. Key methods: embedDocuments, embedQuery, decide, condense,
 * health.
 */
export class OllamaProvider implements ModelProvider {
  private readonly deps: ResolvedOllamaDependencies;

  constructor(
    private readonly config: AppConfig,
    deps?: OllamaProviderDependencies,
  ) {
    const baseFetch = deps?.fetch ?? fetch;
    const dependencyFetch = withTimeout(
      baseFetch,
      config.DEPENDENCY_TIMEOUT_MS,
    );
    // Generation (and a cold model load before it) takes far longer than a
    // health probe, so chat gets its own, longer deadline.
    const generationFetch = withTimeout(
      baseFetch,
      config.GENERATION_TIMEOUT_MS,
    );
    // A rewrite is a one-line JSON, so it gets a short deadline and an output
    // cap: qwen3 can loop while reasoning, and a stuck rewrite must not hold
    // the question for the full generation deadline.
    const rewriteFetch = withTimeout(baseFetch, config.REWRITE_TIMEOUT_MS);
    this.deps = {
      fetch: dependencyFetch,
      rewriteChat:
        deps?.rewriteChat ??
        deps?.chat ??
        (new ChatOllama({
          baseUrl: config.OLLAMA_BASE_URL,
          model: config.OLLAMA_CHAT_MODEL,
          numPredict: config.REWRITE_MAX_TOKENS,
          fetch: rewriteFetch,
        }) as ChatBoundary),
      chat:
        deps?.chat ??
        (new ChatOllama({
          baseUrl: config.OLLAMA_BASE_URL,
          model: config.OLLAMA_CHAT_MODEL,
          fetch: generationFetch,
        }) as ChatBoundary),
      embeddings:
        deps?.embeddings ??
        new OllamaEmbeddings({
          baseUrl: config.OLLAMA_BASE_URL,
          model: config.OLLAMA_EMBEDDING_MODEL,
          dimensions: config.EMBEDDING_DIMENSIONS,
          fetch: dependencyFetch,
        }),
    };
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.deps.embeddings.embedDocuments(texts);
  }

  embedQuery(text: string): Promise<number[]> {
    return this.deps.embeddings.embedQuery(text);
  }

  decide(input: GroundedPrompt): Promise<ModelGeneration> {
    return this.chat(
      this.deps.chat,
      input.system,
      JSON.stringify({ question: input.question, context: input.context }),
    );
  }

  condense(input: CondensePrompt): Promise<ModelGeneration> {
    return this.chat(
      this.deps.rewriteChat,
      input.system,
      JSON.stringify({ history: input.history, question: input.question }),
    );
  }

  /** One chat call: the parsed JSON output plus model and token usage. */
  private async chat(
    client: ChatBoundary,
    system: string,
    human: string,
  ): Promise<ModelGeneration> {
    const result = await client.invoke([
      ["system", system],
      ["human", human],
    ]);

    const usage = readTokenUsage(result);
    return {
      output: readModelOutput(result),
      model: this.config.OLLAMA_CHAT_MODEL,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    };
  }

  async health(): Promise<ModelHealth> {
    try {
      const response = await this.deps.fetch(
        `${this.config.OLLAMA_BASE_URL.replace(/\/$/, "")}/api/tags`,
      );
      if (!response.ok) {
        return unavailableHealth();
      }

      const tags = readModelTags(await response.json());
      if (!tags) {
        return unavailableHealth();
      }

      const chat = tags.has(this.config.OLLAMA_CHAT_MODEL);
      const embeddingTag = tags.has(this.config.OLLAMA_EMBEDDING_MODEL);
      if (!embeddingTag) {
        return { ollama: true, chat, embeddings: false, dimensions: 0 };
      }

      try {
        const probe = await this.deps.embeddings.embedQuery("health");
        return {
          ollama: true,
          chat,
          embeddings: true,
          dimensions: probe.length,
        };
      } catch {
        return { ollama: true, chat, embeddings: false, dimensions: 0 };
      }
    } catch {
      return unavailableHealth();
    }
  }
}
