import { randomUUID } from "node:crypto";
import pino from "pino";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Audience } from "../../src/access/access.types.js";
import { createApp } from "../../src/api/app.js";
import { loadConfig } from "../../src/config/env.js";
import { DocumentRepository } from "../../src/documents/document.repository.js";
import type {
  DocumentVersion,
  DocumentVersionState,
  VersionWarning,
} from "../../src/documents/document.types.js";
import { LifecycleService } from "../../src/documents/lifecycle.service.js";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../src/infra/persistence/database.js";
import { migrate } from "../../src/infra/persistence/migrate.js";
import type { ChunkPayload } from "../../src/infra/vector-store/vector-store.types.js";
import { ActivityTracker } from "../../src/shared/activity-tracker.js";
import type { Clock } from "../../src/shared/shared.types.js";
import { SourceRepository } from "../../src/sources/source.repository.js";
import type { ExtractedLink, Source } from "../../src/sources/sources.types.js";
import { consumerTokenEnv } from "../support/consumer-tokens.js";

const AUTH_TOKEN = "test-auth-token-with-at-least-32-characters";
const ADMIN_AUTH_TOKEN = "test-admin-token-with-at-least-32-characters";
const openDatabases: DatabaseConnection[] = [];

class MutableClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const database of openDatabases.splice(0)) {
    closeDatabase(database);
  }
});

function setup() {
  const config = loadConfig({
    ...consumerTokenEnv(AUTH_TOKEN),
    ADMIN_AUTH_TOKEN,
    DATABASE_PATH: ":memory:",
  });
  const database = openDatabase(":memory:");
  openDatabases.push(database);
  migrate(database);
  const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
  const documents = new DocumentRepository(database, clock);
  const sources = new SourceRepository(database, clock);
  const lifecycle = new LifecycleService(documents, sources);
  const chunksByVersion = new Map<string, ChunkPayload[]>();
  const vectorStore = {
    listVersion: vi.fn(async (versionId: string) =>
      [...(chunksByVersion.get(versionId) ?? [])].sort(
        (left, right) => left.chunkIndex - right.chunkIndex,
      ),
    ),
  };
  const questionService = {
    ask: vi.fn(
      async (
        _question: string,
        _versionIds: string[],
        _requestId?: string,
      ) => ({
        status: "found" as const,
        answer: "Respuesta candidata",
        citations: [],
      }),
    ),
  };
  const activity = new ActivityTracker();
  const app = createApp({
    config,
    logger: pino({ level: "silent" }),
    lifecycle,
    questionService,
    activity,
    admin: {
      sources,
      documents,
      vectorStore,
      sourceChecks: { check: vi.fn() },
      database,
      allowedHosts: config.SOURCE_ALLOWED_HOSTS,
      onSourceChanged: vi.fn(),
    },
  });
  return {
    app,
    config,
    database,
    clock,
    documents,
    sources,
    lifecycle,
    chunksByVersion,
    vectorStore,
    questionService,
    activity,
  };
}

function createSource(
  ctx: ReturnType<typeof setup>,
  audience: Audience = "guest",
): Source {
  const slug = randomUUID();
  const url = `https://sites.google.com/ieselrincon.es/${slug}/inicio`;
  return ctx.sources.create({
    url,
    fetchUrl: url,
    kind: "google_sites",
    title: "Matrícula Ciclos",
    academicYear: "2026-2027",
    audience,
    requiresReview: false,
  });
}

function createVersion(
  ctx: ReturnType<typeof setup>,
  source: Source,
  state: DocumentVersionState = "READY",
  warnings: VersionWarning[] = [],
): DocumentVersion {
  ctx.clock.advance(1_000);
  const versionId = randomUUID();
  ctx.documents.createIndexingVersion({
    documentId: source.documentId,
    versionId,
    academicYear: source.academicYear,
    contentHash: `content-${versionId}`,
    textLength: 123,
  });
  if (state !== "INDEXING") {
    ctx.documents.markReady(versionId);
  }
  if (state !== "INDEXING" && state !== "READY") {
    ctx.documents.activate(source.documentId, versionId);
  }
  if (warnings.length > 0) {
    ctx.documents.setWarnings(versionId, warnings);
  }
  return ctx.documents.findVersion(versionId) as DocumentVersion;
}

function chunk(
  source: Source,
  versionId: string,
  input: {
    chunkIndex: number;
    text: string;
    section?: string;
    sectionPath?: string[];
    links?: ExtractedLink[];
  },
): ChunkPayload {
  return {
    documentId: source.documentId,
    versionId,
    documentTitle: source.title,
    academicYear: source.academicYear,
    sectionPath: input.sectionPath ?? [input.section ?? "Plazos"],
    section: input.section ?? "Plazos",
    chunkIndex: input.chunkIndex,
    contentHash: `content-${versionId}`,
    text: input.text,
    links: input.links ?? [],
  };
}

function setChunks(
  ctx: ReturnType<typeof setup>,
  versionId: string,
  chunks: ChunkPayload[],
) {
  ctx.chunksByVersion.set(versionId, chunks);
}

describe("admin version review", () => {
  it("lists exact version summaries with warnings", async () => {
    const ctx = setup();
    const source = createSource(ctx);
    const active = createVersion(ctx, source, "ACTIVE");
    const warnings = [
      {
        code: "IMAGE_ONLY_SECTION" as const,
        message: "Solo contiene imágenes.",
        section: "Fechas importantes",
      },
    ];
    const candidate = createVersion(ctx, source, "READY", warnings);

    const response = await request(ctx.app)
      .get(`/api/v1/admin/sources/${source.id}/versions`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(2);
    expect(
      response.body.map((v: { versionId: string }) => v.versionId),
    ).toEqual([candidate.id, active.id]);
    expect(response.body[0]).toEqual({
      versionId: candidate.id,
      state: "READY",
      academicYear: "2026-2027",
      contentHash: candidate.contentHash,
      textLength: 123,
      warnings,
      createdAt: candidate.createdAt,
    });
  });

  it("lists chunks in chunkIndex order with characters and links", async () => {
    const ctx = setup();
    const source = createSource(ctx);
    const version = createVersion(ctx, source);
    const links = [{ text: "formulario", url: "https://forms.gle/matricula" }];
    setChunks(ctx, version.id, [
      chunk(source, version.id, { chunkIndex: 2, text: "Tercero" }),
      chunk(source, version.id, { chunkIndex: 1, text: "Segundo", links }),
      chunk(source, version.id, { chunkIndex: 0, text: "Primero" }),
    ]);

    const response = await request(ctx.app)
      .get(`/api/v1/admin/versions/${version.id}/chunks`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      {
        chunkIndex: 0,
        section: "Plazos",
        sectionPath: ["Plazos"],
        characters: 7,
        text: "Primero",
        links: [],
      },
      {
        chunkIndex: 1,
        section: "Plazos",
        sectionPath: ["Plazos"],
        characters: 7,
        text: "Segundo",
        links,
      },
      {
        chunkIndex: 2,
        section: "Plazos",
        sectionPath: ["Plazos"],
        characters: 7,
        text: "Tercero",
        links: [],
      },
    ]);
  });

  it("diffs against ACTIVE and reports 3 to 4 July as one changed section", async () => {
    const ctx = setup();
    const source = createSource(ctx);
    const active = createVersion(ctx, source, "ACTIVE");
    const target = createVersion(ctx, source);
    setChunks(ctx, active.id, [
      chunk(source, active.id, {
        chunkIndex: 0,
        section: "Fechas importantes",
        text: "Plazo del 3 de julio",
      }),
      chunk(source, active.id, {
        chunkIndex: 1,
        section: "Horario",
        text: "De 8:00 a 14:00",
      }),
      chunk(source, active.id, {
        chunkIndex: 2,
        section: "Antigua",
        text: "Sección eliminada",
      }),
    ]);
    setChunks(ctx, target.id, [
      chunk(source, target.id, {
        chunkIndex: 0,
        section: "Fechas importantes",
        text: "Plazo del 4 de julio",
      }),
      chunk(source, target.id, {
        chunkIndex: 1,
        section: "Horario",
        text: "De 8:00 a 14:00",
      }),
      chunk(source, target.id, {
        chunkIndex: 2,
        section: "Nueva",
        text: "Sección añadida",
      }),
    ]);

    const response = await request(ctx.app)
      .get(`/api/v1/admin/versions/${target.id}/diff`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body.againstVersionId).toBe(active.id);
    expect(response.body.changed).toHaveLength(1);
    expect(response.body.changed[0]).toMatchObject({
      before: { section: "Fechas importantes", text: "Plazo del 3 de julio" },
      after: { section: "Fechas importantes", text: "Plazo del 4 de julio" },
    });
    expect(
      response.body.added.map((c: { section: string }) => c.section),
    ).toEqual(["Nueva"]);
    expect(
      response.body.removed.map((c: { section: string }) => c.section),
    ).toEqual(["Antigua"]);
    expect(response.body.unchangedCount).toBe(1);
  });

  it("returns all chunks added and no active counterpart for a first version", async () => {
    const ctx = setup();
    const source = createSource(ctx);
    const version = createVersion(ctx, source);
    setChunks(ctx, version.id, [
      chunk(source, version.id, { chunkIndex: 0, text: "Primero" }),
      chunk(source, version.id, { chunkIndex: 1, text: "Segundo" }),
    ]);

    const response = await request(ctx.app)
      .get(`/api/v1/admin/versions/${version.id}/diff`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      againstVersionId: null,
      removed: [],
      changed: [],
      unchangedCount: 0,
    });
    expect(response.body.added.map((c: { text: string }) => c.text)).toEqual([
      "Primero",
      "Segundo",
    ]);
  });

  it("pairs split sections by occurrence, not by chunkIndex or a lossy map", async () => {
    const ctx = setup();
    const source = createSource(ctx);
    const active = createVersion(ctx, source, "ACTIVE");
    const target = createVersion(ctx, source);
    const sectionPath = ["Matrícula", "Fechas importantes"];
    setChunks(ctx, active.id, [
      chunk(source, active.id, {
        chunkIndex: 0,
        section: "Fechas importantes",
        sectionPath,
        text: "Uno",
      }),
      chunk(source, active.id, {
        chunkIndex: 1,
        section: "Fechas importantes",
        sectionPath,
        text: "Dos",
      }),
    ]);
    setChunks(ctx, target.id, [
      chunk(source, target.id, {
        chunkIndex: 7,
        section: "Fechas importantes",
        sectionPath,
        text: "Uno",
      }),
      chunk(source, target.id, {
        chunkIndex: 8,
        section: "Fechas importantes",
        sectionPath,
        text: "Dos",
      }),
      chunk(source, target.id, {
        chunkIndex: 9,
        section: "Fechas importantes",
        sectionPath,
        text: "Tres",
      }),
    ]);

    const response = await request(ctx.app)
      .get(`/api/v1/admin/versions/${target.id}/diff`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body.unchangedCount).toBe(2);
    expect(response.body.changed).toEqual([]);
    expect(response.body.removed).toEqual([]);
    expect(response.body.added).toHaveLength(1);
    expect(response.body.added[0]).toMatchObject({
      chunkIndex: 9,
      sectionPath,
      text: "Tres",
    });
  });

  it("approves READY and preserves activation errors", async () => {
    const ctx = setup();
    const source = createSource(ctx);
    const previous = createVersion(ctx, source, "ACTIVE");
    const candidate = createVersion(ctx, source);

    const response = await request(ctx.app)
      .post(`/api/v1/admin/versions/${candidate.id}/activate`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      documentId: source.documentId,
      versionId: candidate.id,
      state: "ACTIVE",
    });
    expect(ctx.documents.findVersion(candidate.id)?.state).toBe("ACTIVE");
    expect(ctx.documents.findVersion(previous.id)?.state).toBe("ARCHIVED");

    const indexing = createVersion(ctx, source, "INDEXING");
    const notReady = await request(ctx.app)
      .post(`/api/v1/admin/versions/${indexing.id}/activate`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(notReady.status).toBe(409);
    expect(notReady.body.error.code).toBe("VERSION_NOT_READY");

    const missing = await request(ctx.app)
      .post(`/api/v1/admin/versions/${randomUUID()}/activate`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("VERSION_NOT_FOUND");
  });

  it("archives idempotently and enforces admin auth and version errors", async () => {
    const ctx = setup();
    const source = createSource(ctx);
    const version = createVersion(ctx, source, "ACTIVE");

    const first = await request(ctx.app)
      .post(`/api/v1/admin/versions/${version.id}/archive`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    const second = await request(ctx.app)
      .post(`/api/v1/admin/versions/${version.id}/archive`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(first.status).toBe(200);
    expect(first.body.state).toBe("ARCHIVED");
    expect(second.status).toBe(200);
    expect(second.body.state).toBe("ARCHIVED");
    expect(
      ctx.database
        .prepare(
          "SELECT COUNT(*) AS count FROM vector_cleanup_jobs WHERE version_id = ?",
        )
        .get(version.id),
    ).toEqual({ count: 1 });

    const missing = await request(ctx.app)
      .post(`/api/v1/admin/versions/${randomUUID()}/archive`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("VERSION_NOT_FOUND");

    const publicToken = await request(ctx.app)
      .post(`/api/v1/admin/versions/${version.id}/archive`)
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);
    expect(publicToken.status).toBe(401);
    const anonymous = await request(ctx.app).post(
      `/api/v1/admin/versions/${version.id}/archive`,
    );
    expect(anonymous.status).toBe(401);
  });

  it("previews the candidate for every audience and filters other ACTIVE versions", async () => {
    const ctx = setup();
    const candidateSource = createSource(ctx, "teacher");
    const candidate = createVersion(ctx, candidateSource);
    const external = createVersion(ctx, createSource(ctx, "guest"), "ACTIVE");
    const professor = createVersion(
      ctx,
      createSource(ctx, "teacher"),
      "ACTIVE",
    );

    const response = await request(ctx.app)
      .post(`/api/v1/admin/versions/${candidate.id}/preview`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ question: "Pregunta candidata" });

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("found");
    expect(response.body.requestId).toBe(response.headers["x-request-id"]);
    const externalCall = ctx.questionService.ask.mock.calls[0];
    expect(externalCall?.[0]).toBe("Pregunta candidata");
    expect(externalCall?.[1].sort()).toEqual(
      [candidate.id, external.id].sort(),
    );
    expect(externalCall?.[1]).not.toContain(professor.id);
    expect(externalCall?.[2]).toBe(response.body.requestId);

    const staffResponse = await request(ctx.app)
      .post(`/api/v1/admin/versions/${candidate.id}/preview`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ question: "Pregunta candidata", audience: "teacher" });
    expect(staffResponse.status).toBe(200);
    expect(ctx.questionService.ask.mock.calls[1]?.[1].sort()).toEqual(
      [candidate.id, external.id, professor.id].sort(),
    );

    const indexing = createVersion(ctx, candidateSource, "INDEXING");
    const notPreviewable = await request(ctx.app)
      .post(`/api/v1/admin/versions/${indexing.id}/preview`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ question: "Pregunta" });
    expect(notPreviewable.status).toBe(409);
    expect(notPreviewable.body.error.code).toBe("VERSION_NOT_PREVIEWABLE");

    const missing = await request(ctx.app)
      .post(`/api/v1/admin/versions/${randomUUID()}/preview`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ question: "Pregunta" });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("VERSION_NOT_FOUND");
  });

  it("documents all admin review routes and removes the old public preview", async () => {
    const ctx = setup();

    const response = await request(ctx.app)
      .get("/openapi.json")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    for (const path of [
      "/api/v1/admin/sources/{sourceId}/versions",
      "/api/v1/admin/versions/{versionId}/chunks",
      "/api/v1/admin/versions/{versionId}/diff",
      "/api/v1/admin/versions/{versionId}/activate",
      "/api/v1/admin/versions/{versionId}/archive",
      "/api/v1/admin/versions/{versionId}/preview",
    ]) {
      expect(response.body.paths[path]).toBeDefined();
      expect(
        response.body.paths[path].get?.security ??
          response.body.paths[path].post?.security,
      ).toEqual([{ adminBearerAuth: [] }]);
    }
    expect(response.body.components.schemas.ChunkView).toBeDefined();
    expect(response.body.components.schemas.VersionDiff).toBeDefined();
    expect(
      response.body.paths[
        "/api/v1/documents/{documentId}/versions/{versionId}/preview"
      ],
    ).toBeUndefined();
  });
});
