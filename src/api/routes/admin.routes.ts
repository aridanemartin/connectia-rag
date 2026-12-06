import type { NextFunction, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { audiences } from "../../access/access.types.js";
import { visibleAudiences } from "../../access/audience.js";
import type {
  ChunkView,
  DocumentVersion,
  LifecycleReader,
  VersionDiff,
} from "../../documents/document.types.js";
import { InvalidStateTransitionError } from "../../documents/document.types.js";
import type { ChunkPayload } from "../../infra/vector-store/vector-store.types.js";
import type { QuestionAnswerer } from "../../questions/questions.types.js";
import { ActivityNotAcceptedError } from "../../shared/activity-tracker.js";
import {
  PersistenceConflictError,
  PersistenceNotFoundError,
} from "../../shared/errors.js";
import type { ActivityTracking } from "../../shared/shared.types.js";
import { isHostAllowed } from "../../sources/safe-fetcher.js";
import { detectSourceKind, toFetchUrl } from "../../sources/source-url.js";
import type { Source, SourcePatch } from "../../sources/sources.types.js";
import type { AdminRouteDependencies, VersionSummary } from "../api.types.js";
import { AppError } from "../errors.js";
import {
  mapQuestionError,
  questionBodySchema,
  setRetryAfterIfSaturated,
} from "./questions.routes.js";

export type { AdminRouteDependencies } from "../api.types.js";

const academicYearSchema = z
  .string()
  .regex(/^\d{4}-\d{4}$/u)
  .refine((value) => {
    const [start, end] = value.split("-").map(Number);
    return end === start + 1;
  });
const titleSchema = z.string().trim().min(1).max(300);
const createSourceSchema = z
  .object({
    url: z.string().min(1),
    title: titleSchema,
    academicYear: academicYearSchema,
    audience: z.enum(audiences),
    requiresReview: z.boolean().default(false),
  })
  .strict();
const patchSourceSchema = z
  .object({
    url: z.string().min(1).optional(),
    title: titleSchema.optional(),
    academicYear: academicYearSchema.optional(),
    audience: z.enum(audiences).optional(),
    requiresReview: z.boolean().optional(),
  })
  .strict();

function invalidBody(): AppError {
  return new AppError(
    400,
    "SOURCE_BODY_INVALID",
    "Los datos de la Fuente no son válidos.",
  );
}

function notFound(): AppError {
  return new AppError(
    404,
    "SOURCE_NOT_FOUND",
    "No se ha encontrado la Fuente.",
  );
}

function mapAdminError(error: unknown): never {
  if (error instanceof AppError) {
    throw error;
  }
  if (error instanceof PersistenceConflictError) {
    throw new AppError(
      409,
      "SOURCE_ALREADY_REGISTERED",
      "La Fuente ya está registrada.",
    );
  }
  if (error instanceof PersistenceNotFoundError) {
    throw notFound();
  }
  throw error;
}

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

function mapVersionError(error: unknown, preview = false): never {
  if (error instanceof AppError) throw error;
  if (error instanceof PersistenceNotFoundError) {
    throw new AppError(
      404,
      "VERSION_NOT_FOUND",
      "No se ha encontrado la versión del documento.",
    );
  }
  if (error instanceof InvalidStateTransitionError) {
    throw new AppError(
      409,
      preview ? "VERSION_NOT_PREVIEWABLE" : "VERSION_NOT_READY",
      preview
        ? "La versión del documento no se puede previsualizar."
        : "La versión del documento no está lista para activar.",
    );
  }
  throw error;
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

function toChunkView(chunk: ChunkPayload): ChunkView {
  return {
    chunkIndex: chunk.chunkIndex,
    section: chunk.section,
    sectionPath: [...chunk.sectionPath],
    characters: chunk.text.length,
    text: chunk.text,
    links: chunk.links.map((link) => ({ ...link })),
  };
}

function groupChunks(chunks: readonly ChunkPayload[]) {
  const groups = new Map<string, ChunkPayload[]>();
  for (const chunk of chunks) {
    const key = chunk.sectionPath.join(" › ");
    const group = groups.get(key) ?? [];
    group.push(chunk);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort((left, right) => left.chunkIndex - right.chunkIndex);
  }
  return groups;
}

function sameLinks(
  left: ChunkPayload["links"],
  right: ChunkPayload["links"],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (link, index) =>
        link.text === right[index]?.text && link.url === right[index]?.url,
    )
  );
}

function buildVersionDiff(
  activeChunks: readonly ChunkPayload[],
  targetChunks: readonly ChunkPayload[],
  againstVersionId: string | null,
): VersionDiff {
  const activeGroups = groupChunks(activeChunks);
  const targetGroups = groupChunks(targetChunks);
  const added: ChunkView[] = [];
  const removed: ChunkView[] = [];
  const changed: VersionDiff["changed"] = [];
  let unchangedCount = 0;

  for (const [key, targetGroup] of targetGroups) {
    const activeGroup = activeGroups.get(key);
    if (!activeGroup) {
      added.push(...targetGroup.map(toChunkView));
      continue;
    }
    const shared = Math.min(activeGroup.length, targetGroup.length);
    for (let index = 0; index < shared; index += 1) {
      const before = activeGroup[index] as ChunkPayload;
      const after = targetGroup[index] as ChunkPayload;
      if (before.text !== after.text || !sameLinks(before.links, after.links)) {
        changed.push({
          before: toChunkView(before),
          after: toChunkView(after),
        });
      } else {
        unchangedCount += 1;
      }
    }
    removed.push(...activeGroup.slice(shared).map(toChunkView));
    added.push(...targetGroup.slice(shared).map(toChunkView));
  }
  for (const [key, activeGroup] of activeGroups) {
    if (!targetGroups.has(key)) {
      removed.push(...activeGroup.map(toChunkView));
    }
  }

  return { againstVersionId, added, removed, changed, unchangedCount };
}

/** Registers Source administration, review and synchronous check routes. */
export function createAdminRouter(
  deps: AdminRouteDependencies,
  activity: ActivityTracking | undefined,
  lifecycle: LifecycleReader,
  questionService: QuestionAnswerer,
): Router {
  const router = Router();

  router.post("/sources", (request, response) => {
    runSynchronously(() => {
      const parsed = createSourceSchema.safeParse(request.body);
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
      const parsed = patchSourceSchema.safeParse(request.body);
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
          const parsed = questionBodySchema.safeParse(request.body);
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
