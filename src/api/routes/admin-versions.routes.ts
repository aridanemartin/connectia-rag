import type { NextFunction, Response } from "express";
import { Router } from "express";
import { visibleAudiences } from "../../access/audience.js";
import type {
  DocumentVersion,
  LifecycleReader,
} from "../../documents/document.types.js";
import { buildVersionDiff, toChunkView } from "../../documents/version-diff.js";
import type { QuestionAnswerer } from "../../questions/questions.types.js";
import { ActivityNotAcceptedError } from "../../shared/activity-tracker.js";
import type { ActivityTracking } from "../../shared/shared.types.js";
import { mapVersionError } from "../admin-errors.js";
import type { AdminRouteDependencies } from "../api.types.js";
import { AppError } from "../errors.js";
import { questionRequestSchema } from "../schemas/questions.schemas.js";
import {
  mapQuestionError,
  setRetryAfterIfSaturated,
} from "./questions.routes.js";

function requireVersion(
  deps: AdminRouteDependencies,
  versionId: string,
): DocumentVersion {
  const version = deps.documents.findVersion(versionId);
  if (!version) {
    throw new AppError(
      404,
      "VERSION_NOT_FOUND",
      "No se ha encontrado la versión del documento.",
    );
  }
  return version;
}

function runVersionActivity(
  activity: ActivityTracking | undefined,
  execute: () => Promise<void>,
  next: NextFunction,
  response: Response,
): void {
  if (!activity) {
    void execute().catch(next);
    return;
  }
  void activity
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
}

/** Registers /admin/versions: chunks, diff, activation, archive and preview. */
export function createAdminVersionsRouter(
  deps: AdminRouteDependencies,
  activity: ActivityTracking | undefined,
  lifecycle: LifecycleReader,
  questionService: QuestionAnswerer,
): Router {
  const router = Router();

  router.get("/versions/:versionId/chunks", (request, response, next) => {
    runVersionActivity(
      activity,
      async () => {
        try {
          const version = requireVersion(deps, request.params.versionId);
          const chunks = await deps.vectorStore.listVersion(version.id);
          response.status(200).json(chunks.map(toChunkView));
        } catch (error) {
          mapVersionError(error);
        }
      },
      next,
      response,
    );
  });

  router.get("/versions/:versionId/diff", (request, response, next) => {
    runVersionActivity(
      activity,
      async () => {
        try {
          const target = requireVersion(deps, request.params.versionId);
          const active = deps.documents
            .listVersions(target.documentId)
            .find(
              (candidate) =>
                candidate.state === "ACTIVE" && candidate.id !== target.id,
            );
          const [targetChunks, activeChunks] = await Promise.all([
            deps.vectorStore.listVersion(target.id),
            active
              ? deps.vectorStore.listVersion(active.id)
              : Promise.resolve([]),
          ]);
          response
            .status(200)
            .json(
              buildVersionDiff(activeChunks, targetChunks, active?.id ?? null),
            );
        } catch (error) {
          mapVersionError(error);
        }
      },
      next,
      response,
    );
  });

  router.post("/versions/:versionId/activate", (request, response, next) => {
    runVersionActivity(
      activity,
      async () => {
        try {
          const target = requireVersion(deps, request.params.versionId);
          const activated = lifecycle.activate(target.documentId, target.id);
          response.status(200).json({
            documentId: activated.documentId,
            versionId: activated.id,
            state: activated.state,
          });
        } catch (error) {
          mapVersionError(error);
        }
      },
      next,
      response,
    );
  });

  router.post("/versions/:versionId/archive", (request, response, next) => {
    runVersionActivity(
      activity,
      async () => {
        try {
          const target = requireVersion(deps, request.params.versionId);
          const archived = lifecycle.archive(target.documentId, target.id);
          response.status(200).json({
            documentId: archived.documentId,
            versionId: archived.id,
            state: archived.state,
          });
        } catch (error) {
          mapVersionError(error);
        }
      },
      next,
      response,
    );
  });

  router.post("/versions/:versionId/preview", (request, response, next) => {
    runVersionActivity(
      activity,
      async () => {
        try {
          const version = requireVersion(deps, request.params.versionId);
          const parsed = questionRequestSchema.safeParse(request.body);
          if (!parsed.success) {
            throw new AppError(
              400,
              "QUESTION_INVALID",
              "La pregunta debe tener entre 1 y 1000 caracteres.",
            );
          }
          let previewVersionIds: string[];
          try {
            previewVersionIds = lifecycle.allowedPreviewVersions(
              version.documentId,
              version.id,
            );
          } catch (error) {
            mapVersionError(error, true);
          }
          const visibleActive = new Set(
            deps.sources.activeVersionIdsForAudiences(
              visibleAudiences(parsed.data.audience),
            ),
          );
          const allowed = previewVersionIds.filter(
            (versionId) =>
              versionId === version.id || visibleActive.has(versionId),
          );
          const result = await questionService.ask(
            parsed.data.question,
            allowed,
            request.requestId,
            parsed.data.history,
          );
          response
            .status(200)
            .json({ ...result, requestId: request.requestId });
        } catch (error) {
          mapQuestionError(error);
        }
      },
      next,
      response,
    );
  });

  return router;
}
