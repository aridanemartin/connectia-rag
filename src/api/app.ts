import express, { type Express, type Request, type Response } from "express";
import pino from "pino";
import { pinoHttp } from "pino-http";
import { loadConfig } from "../config/env.js";
import { collectRuntimeMetrics } from "../diagnostics/runtime-metrics.js";
import type { LifecycleReader } from "../documents/document.types.js";
import type { Readiness } from "../health/health.types.js";
import type { QuestionAnswerer } from "../questions/questions.types.js";
import { ActivityTracker } from "../shared/activity-tracker.js";
import type { AppDependencies } from "./api.types.js";
import { AppError } from "./errors.js";
import { authenticate } from "./middleware/authenticate.js";
import { authenticateAdmin } from "./middleware/authenticate-admin.js";
import { errorHandler } from "./middleware/error-handler.js";
import { requestId } from "./middleware/request-id.js";
import { createOpenApiDocument, createSwaggerUiHtml } from "./openapi.js";
import { createAdminSourcesRouter } from "./routes/admin-sources.routes.js";
import { createAdminVersionsRouter } from "./routes/admin-versions.routes.js";
import { createHealthRouter } from "./routes/health.routes.js";
import { createInternalMetricsRouter } from "./routes/internal-metrics.routes.js";
import { createQuestionsRouter } from "./routes/questions.routes.js";

export type { AppDependencies } from "./api.types.js";

function unavailableLifecycle(): LifecycleReader {
  return {
    activate: () => {
      throw new AppError(
        503,
        "LIFECYCLE_UNAVAILABLE",
        "El servicio de ciclo de vida no está disponible.",
      );
    },
    archive: () => {
      throw new AppError(
        503,
        "LIFECYCLE_UNAVAILABLE",
        "El servicio de ciclo de vida no está disponible.",
      );
    },
    allowedActiveVersions: () => [],
    allowedPreviewVersions: () => [],
  };
}

function unavailableReadiness(): Readiness {
  return {
    check: async () => ({
      status: "not_ready",
      dependencies: {
        sqlite: "not_ready",
        qdrant: "not_ready",
        collection: "not_ready",
        ollama: "not_ready",
        chatModel: "not_ready",
        embeddingModel: "not_ready",
        embeddingDimensions: "not_ready",
      },
    }),
  };
}

function unavailableQuestionService(): QuestionAnswerer {
  return {
    ask: async () => {
      throw new AppError(
        503,
        "QUESTION_UNAVAILABLE",
        "El servicio de preguntas no está disponible.",
      );
    },
  };
}

export function createApp(deps: Partial<AppDependencies> = {}): Express {
  const config = deps.config ?? loadConfig(process.env);
  const logger = deps.logger ?? pino({ level: config.LOG_LEVEL });
  const readiness = deps.readiness ?? unavailableReadiness();
  const lifecycle = deps.lifecycle ?? unavailableLifecycle();
  const questionService = deps.questionService ?? unavailableQuestionService();
  const activity = deps.activity ?? new ActivityTracker();
  const app = express();
  const openApiDocument = createOpenApiDocument();
  const swaggerUiHtml = createSwaggerUiHtml(openApiDocument);

  app.use(requestId);
  app.use(express.json());
  app.use(
    pinoHttp<Request, Response>({
      logger,
      genReqId: (request) => request.requestId,
      serializers: {
        req: (request) => ({
          id: request.id,
          method: request.method,
          url: request.url.split("?", 1)[0],
        }),
      },
    }),
  );
  app.use("/health", createHealthRouter(readiness));
  // API documentation is public so students can browse it; every operation
  // it describes still requires its bearer token.
  app.get("/openapi.json", (_request, response) => {
    response.status(200).json(openApiDocument);
  });
  app.get(["/docs", "/docs/"], (_request, response) => {
    response.status(200).type("html").send(swaggerUiHtml);
  });
  if (config.ADMIN_AUTH_TOKEN) {
    app.use("/api/v1/admin", authenticateAdmin(config.ADMIN_AUTH_TOKEN));
    if (deps.admin) {
      app.use(
        "/api/v1/admin",
        createAdminSourcesRouter(deps.admin, activity),
        createAdminVersionsRouter(
          deps.admin,
          activity,
          lifecycle,
          questionService,
        ),
      );
    } else {
      app.use("/api/v1/admin", (_request, _response, next) => {
        next(
          new AppError(
            503,
            "ADMIN_UNAVAILABLE",
            "La API de administración no está disponible.",
          ),
        );
      });
    }
  } else {
    app.use("/api/v1/admin", (_request, _response, next) => {
      next(new AppError(404, "NOT_FOUND", "Recurso no encontrado."));
    });
  }
  app.use(authenticate(config));
  if (config.ENABLE_INTERNAL_METRICS) {
    app.use(
      "/internal",
      createInternalMetricsRouter({ collectMetrics: collectRuntimeMetrics }),
    );
  }
  app.use(
    "/api/v1/questions",
    createQuestionsRouter(questionService, lifecycle, activity),
  );
  app.use((_request, _response, next) => {
    next(new AppError(404, "NOT_FOUND", "Recurso no encontrado."));
  });
  app.use(errorHandler);

  return app;
}
