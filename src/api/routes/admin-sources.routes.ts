import type { NextFunction, Response } from "express";
import { Router } from "express";
import type { DocumentVersion } from "../../documents/document.types.js";
import { ActivityNotAcceptedError } from "../../shared/activity-tracker.js";
import type { ActivityTracking } from "../../shared/shared.types.js";
import { isHostAllowed } from "../../sources/safe-fetcher.js";
import { detectSourceKind, toFetchUrl } from "../../sources/source-url.js";
import type { Source, SourcePatch } from "../../sources/sources.types.js";
import { invalidBody, mapAdminError, notFound } from "../admin-errors.js";
import type { AdminRouteDependencies, VersionSummary } from "../api.types.js";
import { AppError } from "../errors.js";
import {
  createSourceRequestSchema,
  updateSourceRequestSchema,
} from "../schemas/sources.schemas.js";

function normalizeSourceLocation(
  rawUrl: string,
  allowedHosts: readonly string[],
) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AppError(
      400,
      "SOURCE_URL_UNSUPPORTED",
      "La URL de la Fuente no es compatible.",
    );
  }
  const kind = detectSourceKind(url);
  if (!kind) {
    throw new AppError(
      400,
      "SOURCE_URL_UNSUPPORTED",
      "La URL de la Fuente no es compatible.",
    );
  }
  if (!isHostAllowed(url.hostname, [...allowedHosts])) {
    throw new AppError(
      400,
      "SOURCE_HOST_NOT_ALLOWED",
      "El dominio de la Fuente no está permitido.",
    );
  }
  return { url: rawUrl, fetchUrl: toFetchUrl(url).href, kind };
}

function requireSource(deps: AdminRouteDependencies, sourceId: string): Source {
  const source = deps.sources.find(sourceId);
  if (!source) {
    throw notFound();
  }
  return source;
}

function runSynchronously(operation: () => void): void {
  try {
    operation();
  } catch (error) {
    mapAdminError(error);
  }
}

function checkSource(
  deps: AdminRouteDependencies,
  activity: ActivityTracking | undefined,
  sourceId: string,
  response: Response,
  next: NextFunction,
): void {
  const execute = async (signal?: AbortSignal) => {
    try {
      const result = await deps.sourceChecks.check(sourceId, signal);
      response.status(200).json(result);
    } catch (error) {
      mapAdminError(error);
    }
  };
  if (!activity) {
    void execute().catch(next);
    return;
  }
  void activity
    .run((signal) => execute(signal))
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

function toVersionSummary(version: DocumentVersion): VersionSummary {
  return {
    versionId: version.id,
    state: version.state,
    academicYear: version.academicYear,
    contentHash: version.contentHash,
    textLength: version.textLength,
    warnings: version.warnings,
    createdAt: version.createdAt,
  };
}

/** Registers /admin/sources: Fuente CRUD, Comprobaciones and their Versiones. */
export function createAdminSourcesRouter(
  deps: AdminRouteDependencies,
  activity: ActivityTracking | undefined,
): Router {
  const router = Router();

  router.post("/sources", (request, response) => {
    runSynchronously(() => {
      const parsed = createSourceRequestSchema.safeParse(request.body);
      if (!parsed.success) throw invalidBody();
      const source = deps.sources.create({
        ...normalizeSourceLocation(parsed.data.url, deps.allowedHosts),
        title: parsed.data.title,
        academicYear: parsed.data.academicYear,
        audience: parsed.data.audience,
        requiresReview: parsed.data.requiresReview,
      });
      deps.onSourceChanged(source.id);
      response.status(201).json(source);
    });
  });

  router.get("/sources", (_request, response) => {
    runSynchronously(() => {
      response.status(200).json(deps.sources.list());
    });
  });

  router.get("/sources/:sourceId", (request, response) => {
    runSynchronously(() => {
      response.status(200).json(requireSource(deps, request.params.sourceId));
    });
  });

  router.patch("/sources/:sourceId", (request, response) => {
    runSynchronously(() => {
      const parsed = updateSourceRequestSchema.safeParse(request.body);
      if (!parsed.success) throw invalidBody();
      const current = requireSource(deps, request.params.sourceId);
      const { url, ...metadata } = parsed.data;
      const patch: SourcePatch = metadata;
      if (url !== undefined) {
        Object.assign(patch, normalizeSourceLocation(url, deps.allowedHosts));
      }
      const updated = deps.sources.update(current.id, patch);
      if (patch.fetchUrl !== undefined && patch.fetchUrl !== current.fetchUrl) {
        deps.onSourceChanged(updated.id);
      }
      response.status(200).json(updated);
    });
  });

  router.delete("/sources/:sourceId", (request, response) => {
    runSynchronously(() => {
      const source = requireSource(deps, request.params.sourceId);
      deps.database.transaction(() => {
        deps.documents.archiveDocumentVersions(source.documentId);
        deps.sources.delete(source.id);
      })();
      response.status(204).end();
    });
  });

  router.post("/sources/:sourceId/check", (request, response, next) => {
    checkSource(deps, activity, request.params.sourceId, response, next);
  });

  router.get("/sources/:sourceId/versions", (request, response) => {
    runSynchronously(() => {
      const source = requireSource(deps, request.params.sourceId);
      response
        .status(200)
        .json(
          deps.documents.listVersions(source.documentId).map(toVersionSummary),
        );
    });
  });

  return router;
}
