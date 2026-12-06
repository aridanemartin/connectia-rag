import type { AppConfig } from "../config/config.types.js";
import { ReadinessService } from "../health/readiness.service.js";
import { OllamaProvider } from "../infra/models/ollama-provider.js";
import { SqliteFileHealth } from "../infra/persistence/sqlite-file-health.js";
import { QdrantVectorStore } from "../infra/vector-store/qdrant-vector-store.js";

/** Readiness probe wired to the real SQLite file, Qdrant and Ollama. */
export function createReadiness(config: AppConfig): ReadinessService {
  return new ReadinessService(config, {
    sqlite: new SqliteFileHealth(config.DATABASE_PATH),
    vectorStore: new QdrantVectorStore(config),
    modelProvider: new OllamaProvider(config),
  });
}
