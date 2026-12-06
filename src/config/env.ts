import type { AppConfig } from "./config.types.js";
import { envSchema } from "./env.schema.js";

export type { AppConfig };

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  return envSchema.parse(env);
}
