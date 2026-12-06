import type { Request, RequestHandler, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { audiences } from "../../access/access.types.js";
import { isAudienceAllowed } from "../../access/audience.js";
import type { LifecycleReader } from "../../documents/document.types.js";
import type { QuestionAnswerer } from "../../questions/questions.types.js";
import { ActivityNotAcceptedError } from "../../shared/activity-tracker.js";
import type { ActivityTracking } from "../../shared/shared.types.js";
import type { QuestionRouteDependencies } from "../api.types.js";
import { AppError } from "../errors.js";

export type { QuestionRouteDependencies } from "../api.types.js";

export const questionBodySchema = z
  .object({
    question: z
      .string()
      .transform((value) => value.trim().normalize("NFC"))
      .pipe(
        z
          .string()
          .min(1)
          .max(1000)
          .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value)),
      ),
    audience: z.enum(audiences).default("guest"),
  })
  .strict();

export function mapQuestionError(error: unknown): never {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    throw error;
  }
  const code = (error as { code: string }).code;
  switch (code) {
    case "QUESTION_INVALID":
      throw new AppError(
        400,
        "QUESTION_INVALID",
        "La pregunta debe tener entre 1 y 1000 caracteres.",
      );
    case "QUESTION_QUEUE_SATURATED":
      throw new AppError(
        429,
        "QUEUE_SATURATED",
        "La cola de generación está saturada. Inténtelo de nuevo.",
      );
    case "QUESTION_QUEUE_TIMEOUT":
      throw new AppError(
        503,
        "QUESTION_QUEUE_TIMEOUT",
        "La pregunta tardó demasiado en procesarse.",
      );
    case "MODEL_OUTPUT_INVALID":
      throw new AppError(
        502,
        "MODEL_OUTPUT_INVALID",
        "El modelo no devolvió una respuesta válida.",
      );
    default:
      throw error;
  }
}

export function setRetryAfterIfSaturated(
  error: unknown,
  response: Response,
): void {
  if (
    error instanceof AppError &&
    error.status === 429 &&
    error.code === "QUEUE_SATURATED"
  ) {
    response.setHeader("Retry-After", "1");
  }
}

function canonicalHandler(deps: QuestionRouteDependencies): RequestHandler {
  return (request: Request, response: Response, next) => {
    const execute = async () => {
      try {
        const parsed = questionBodySchema.safeParse(request.body);
        if (!parsed.success) {
          throw new AppError(
            400,
            "QUESTION_INVALID",
            "La pregunta debe tener entre 1 y 1000 caracteres.",
          );
        }
        if (
          !isAudienceAllowed(
            parsed.data.audience,
            request.maxAudience ?? "guest",
          )
        ) {
          throw new AppError(
            403,
            "AUDIENCE_NOT_ALLOWED",
            "La Audiencia solicitada supera la permitida para este token.",
          );
        }
        const allowedVersionIds = deps.lifecycle.allowedActiveVersions(
          parsed.data.audience,
        );
        const result = await deps.questionService.ask(
          parsed.data.question,
          allowedVersionIds,
          request.requestId,
        );
        response.status(200).json({ ...result, requestId: request.requestId });
      } catch (error) {
        throw mapQuestionError(error);
      }
    };

    if (!deps.activity) {
      void execute().catch(next);
      return;
    }
    void deps.activity
      .run(async () => {
        try {
          await execute();
        } catch (error) {
          setRetryAfterIfSaturated(error, response);
          next(error);
        }
      })
      .catch((error: unknown) => {
        if (error instanceof ActivityNotAcceptedError) {
          next(
            new AppError(
              503,
              "SERVER_SHUTTING_DOWN",
              "El servidor se está apagando.",
            ),
          );
          return;
        }
        next(error);
      });
  };
}

export function createQuestionsRouter(
  questionService: QuestionAnswerer,
  lifecycle: LifecycleReader,
  activity?: ActivityTracking,
): Router {
  const router = Router();
  router.post("/", canonicalHandler({ questionService, lifecycle, activity }));
  return router;
}
