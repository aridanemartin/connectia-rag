import type { Logger } from "pino";
import type { AppConfig } from "../config/config.types.js";
import type { LifecycleReader } from "../documents/document.types.js";
import type { Readiness } from "../health/health.types.js";
import type { QuestionService } from "../rag/question.service.js";
import type { ActivityTracker } from "../shared/activity-tracker.js";

// ── app.ts ──────────────────────────────────────────────────────────

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  readiness: Readiness;
  lifecycle: LifecycleReader;
  questionService: Pick<QuestionService, "ask">;
  activity: ActivityTracker;
}

// ── middleware/error-handler.ts ─────────────────────────────────────

export interface BodyParserError extends Error {
  type?: string;
  status?: number;
}

// ── middleware/request-id.ts ────────────────────────────────────────

declare module "express-serve-static-core" {
  interface Request {
    requestId: string;
  }
}

// ── routes/questions.ts ─────────────────────────────────────────────

export interface QuestionRouteDependencies {
  questionService: Pick<QuestionService, "ask">;
  lifecycle: LifecycleReader;
  activity?: ActivityTracker;
}
