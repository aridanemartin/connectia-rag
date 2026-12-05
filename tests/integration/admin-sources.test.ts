import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pino from "pino";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/api/app.js";
import { loadConfig } from "../../src/config/env.js";
import { LifecycleService } from "../../src/documents/lifecycle.service.js";
import {
  closeDatabase,
  type DatabaseConnection,
  openDatabase,
} from "../../src/persistence/database.js";
import { migrate } from "../../src/persistence/migrate.js";
import { DocumentRepository } from "../../src/persistence/repositories/document.repository.js";
import { IndexingJobRepository } from "../../src/persistence/repositories/indexing-job.repository.js";
import { SourceRepository } from "../../src/persistence/repositories/source.repository.js";
import { ActivityTracker } from "../../src/shared/activity-tracker.js";
import type { Clock } from "../../src/shared/clock.js";
import type { SafeFetcher } from "../../src/sources/safe-fetcher.js";
import { SourceCheckService } from "../../src/sources/source-check.service.js";
import type {
  CheckResult,
  FetchOutcome,
  NewSource,
  Source,
} from "../../src/sources/sources.types.js";
import { consumerTokenEnv } from "../support/consumer-tokens.js";

const AUTH_TOKEN = "test-auth-token-with-at-least-32-characters";
const ADMIN_AUTH_TOKEN = "test-admin-token-with-at-least-32-characters";
const DOC_ID = "1525uY-ETdxrCrMxt_5yAB0y8CtMTaX-38VJpI6SY7Hs";
const DOC_EDIT_URL = `https://docs.google.com/document/d/${DOC_ID}/edit`;
const DOC_FETCH_URL = `https://docs.google.com/document/d/${DOC_ID}/export?format=html`;
const fixtureHtml = readFileSync(
  new URL("../../fixtures/sources/curso-python.html", import.meta.url),
  "utf8",
);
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

function setup(
  options: {
    adminToken?: string;
    authDisabled?: boolean;
    allowedHosts?: string[];
    fetcher?: Pick<SafeFetcher, "fetch">;
  } = {},
) {
  const config = loadConfig({
    ...consumerTokenEnv(AUTH_TOKEN),
    ADMIN_AUTH_TOKEN: options.adminToken,
    AUTH_DISABLED: options.authDisabled ? "true" : "false",
    DATABASE_PATH: ":memory:",
    SOURCE_ALLOWED_HOSTS: options.allowedHosts?.join(","),
  });
  const database = openDatabase(":memory:");
  openDatabases.push(database);
  migrate(database);
  const clock = new MutableClock(new Date("2026-11-29T10:00:00.000Z"));
  const documents = new DocumentRepository(database, clock);
  const sources = new SourceRepository(database, clock);
  const jobs = new IndexingJobRepository(database, clock);
  const lifecycle = new LifecycleService(documents, sources);
  const activity = new ActivityTracker();
  const fetcher = options.fetcher ?? {
    fetch: vi.fn(
      async (url: URL): Promise<FetchOutcome> => ({
        kind: "ok",
        finalUrl: url,
        html: fixtureHtml,
      }),
    ),
  };
  const sourceChecks = new SourceCheckService({
    database,
    sources,
    documents,
    jobs,
    fetcher,
    clock,
    failureArchiveThreshold: config.SOURCE_FAILURE_ARCHIVE_THRESHOLD,
  });
  const questionService = {
    ask: vi.fn(async (_question: string, _allowedVersionIds: string[]) => ({
      status: "not_found" as const,
      answer: null,
      citations: [],
    })),
  };
  const onSourceChanged = vi.fn();
  const app = createApp({
    config,
    logger: pino({ level: "silent" }),
    lifecycle,
    questionService,
    activity,
    admin: {
      sources,
      documents,
      sourceChecks,
      vectorStore: { listVersion: vi.fn(async () => []) },
      database,
      allowedHosts: config.SOURCE_ALLOWED_HOSTS,
      onSourceChanged,
    },
  });
  return {
    app,
    config,
    database,
    clock,
    documents,
    sources,
    jobs,
    lifecycle,
    activity,
    fetcher,
    sourceChecks,
    questionService,
    onSourceChanged,
  };
}

function newSource(overrides: Partial<NewSource> = {}): NewSource {
  const slug = randomUUID();
  const url = `https://sites.google.com/ieselrincon.es/${slug}/inicio`;
  return {
    url,
    fetchUrl: url,
    kind: "google_sites",
    title: "Curso de Python",
    academicYear: "2026-2027",
    audience: "guest",
    requiresReview: false,
    ...overrides,
  };
}

function createSource(
  ctx: ReturnType<typeof setup>,
  overrides: Partial<NewSource> = {},
): Source {
  return ctx.sources.create(newSource(overrides));
}

function activateVersion(
  ctx: ReturnType<typeof setup>,
  source: Source,
): string {
  const versionId = randomUUID();
  ctx.documents.createIndexingVersion({
    documentId: source.documentId,
    versionId,
    academicYear: source.academicYear,
    contentHash: `content-${versionId}`,
    textLength: 1_000,
  });
  ctx.documents.markReady(versionId);
  ctx.documents.activate(source.documentId, versionId);
  return versionId;
}

function docsBody(url = DOC_EDIT_URL) {
  return {
    url,
    title: "Convalidaciones",
    academicYear: "2026-2027",
    audience: "guest",
  };
}

describe("admin authentication", () => {
  it("returns 404 for every admin URL when ADMIN_AUTH_TOKEN is absent", async () => {
    const ctx = setup();

    const anonymous = await request(ctx.app).get("/api/v1/admin/sources");
    const withPublicToken = await request(ctx.app)
      .get("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(anonymous.status).toBe(404);
    expect(withPublicToken.status).toBe(404);
  });

  it("rejects the public token on admin routes", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });

    const response = await request(ctx.app)
      .get("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("does not open admin when AUTH_DISABLED is true", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN, authDisabled: true });

    const response = await request(ctx.app).get("/api/v1/admin/sources");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects an ADMIN_AUTH_TOKEN equal to the teacher consumer token", () => {
    expect(() =>
      loadConfig({
        ...consumerTokenEnv(AUTH_TOKEN),
        ADMIN_AUTH_TOKEN: AUTH_TOKEN,
      }),
    ).toThrow(/ADMIN_AUTH_TOKEN debe ser distinto/);
  });
});

describe("admin sources", () => {
  it("creates and reads a Google Doc with its original and normalized URLs", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });
    const originalUrl = `${DOC_EDIT_URL}?tab=t.0#heading=h.abc123`;

    const response = await request(ctx.app)
      .post("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send(docsBody(originalUrl));

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      url: originalUrl,
      fetchUrl: DOC_FETCH_URL,
      kind: "google_doc",
      title: "Convalidaciones",
      academicYear: "2026-2027",
      audience: "guest",
      requiresReview: false,
    });
    const source = ctx.sources.find(response.body.id);
    expect(source?.fetchUrl).toBe(DOC_FETCH_URL);
    expect(ctx.onSourceChanged).toHaveBeenCalledExactlyOnceWith(source?.id);

    const listed = await request(ctx.app)
      .get("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(1);

    const fetched = await request(ctx.app)
      .get(`/api/v1/admin/sources/${source?.id}`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toMatchObject({ id: source?.id, url: originalUrl });
  });

  it("returns 409 for duplicate normalized Google Doc URLs", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });

    const first = await request(ctx.app)
      .post("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send(docsBody(DOC_EDIT_URL));
    const duplicate = await request(ctx.app)
      .post("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send(docsBody(`${DOC_EDIT_URL}?tab=t.0#heading=h.other`));

    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("SOURCE_ALREADY_REGISTERED");
    expect(ctx.sources.list()).toHaveLength(1);
    expect(ctx.onSourceChanged).toHaveBeenCalledTimes(1);
  });

  it("rejects unsupported URLs and supported hosts outside the allowlist", async () => {
    const ctx = setup({
      adminToken: ADMIN_AUTH_TOKEN,
      allowedHosts: ["docs.google.com"],
    });

    const todoFp = await request(ctx.app)
      .post("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send(docsBody("https://www.todofp.es/convalidaciones"));
    expect(todoFp.status).toBe(400);
    expect(todoFp.body.error.code).toBe("SOURCE_URL_UNSUPPORTED");

    const sites = await request(ctx.app)
      .post("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send(docsBody("https://sites.google.com/ieselrincon.es/curso/inicio"));
    expect(sites.status).toBe(400);
    expect(sites.body.error.code).toBe("SOURCE_HOST_NOT_ALLOWED");
  });

  it("updates audience visibility immediately without triggering another check", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });
    const source = createSource(ctx, {
      title: "Internal only staff resources to read",
      audience: "teacher",
    });
    const versionId = activateVersion(ctx, source);

    await request(ctx.app)
      .post("/api/v1/questions")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`)
      .send({ question: "Pregunta" });
    expect(ctx.questionService.ask.mock.calls[0]?.[1]).toEqual([]);

    const patched = await request(ctx.app)
      .patch(`/api/v1/admin/sources/${source.id}`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ audience: "guest" });
    expect(patched.status).toBe(200);
    expect(patched.body.audience).toBe("guest");
    expect(ctx.onSourceChanged).not.toHaveBeenCalled();

    await request(ctx.app)
      .post("/api/v1/questions")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`)
      .send({ question: "Pregunta" });
    expect(ctx.questionService.ask.mock.calls[1]?.[1]).toEqual([versionId]);
  });

  it("preserves omitted requiresReview and only reports real URL changes", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });
    const originalUrl = newSource().url;
    const created = await request(ctx.app)
      .post("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ ...docsBody(originalUrl), requiresReview: true });
    expect(created.status).toBe(201);

    const metadata = await request(ctx.app)
      .patch(`/api/v1/admin/sources/${created.body.id}`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ title: "Nuevo título", audience: "teacher" });
    expect(metadata.status).toBe(200);
    expect(metadata.body.requiresReview).toBe(true);

    const sameNormalizedUrl = await request(ctx.app)
      .patch(`/api/v1/admin/sources/${created.body.id}`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ url: `${originalUrl}?tab=t.0#section` });
    expect(sameNormalizedUrl.status).toBe(200);

    const changedUrl = newSource().url;
    const changed = await request(ctx.app)
      .patch(`/api/v1/admin/sources/${created.body.id}`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ url: changedUrl });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      url: changedUrl,
      fetchUrl: changedUrl,
      requiresReview: true,
    });

    expect(ctx.onSourceChanged.mock.calls).toEqual([
      [created.body.id],
      [created.body.id],
    ]);
    expect(ctx.sources.find(created.body.id)?.requiresReview).toBe(true);
  });

  it("deletes a source, archives its active version and schedules cleanup", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });
    const source = createSource(ctx);
    const versionId = activateVersion(ctx, source);

    const response = await request(ctx.app)
      .delete(`/api/v1/admin/sources/${source.id}`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);

    expect(response.status).toBe(204);
    expect(ctx.sources.find(source.id)).toBeNull();
    expect(ctx.documents.findVersion(versionId)?.state).toBe("ARCHIVED");
    expect(
      ctx.database
        .prepare(
          "SELECT version_id FROM vector_cleanup_jobs WHERE version_id = ?",
        )
        .all(versionId),
    ).toEqual([{ version_id: versionId }]);

    const missing = await request(ctx.app)
      .get(`/api/v1/admin/sources/${source.id}`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toMatchObject({
      code: "SOURCE_NOT_FOUND",
      message: "No se ha encontrado la Fuente.",
    });
  });

  it("checks now synchronously: new_version, then unchanged after activation", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });
    const sourceUrl = newSource().url;
    const created = await request(ctx.app)
      .post("/api/v1/admin/sources")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send(docsBody(sourceUrl));
    const source = ctx.sources.find(created.body.id);
    if (!source) throw new Error("Source was not created");

    const first = await request(ctx.app)
      .post(`/api/v1/admin/sources/${source.id}/check`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      sourceId: source.id,
      outcome: "new_version",
      reason: null,
    });
    const versionId = first.body.versionId as string;
    ctx.documents.markReady(versionId);
    ctx.documents.activate(source.documentId, versionId);
    ctx.clock.advance(3_600_000);

    const second = await request(ctx.app)
      .post(`/api/v1/admin/sources/${source.id}/check`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      sourceId: source.id,
      outcome: "unchanged",
      versionId,
      reason: null,
    } satisfies CheckResult);
  });

  it("propagates the shared shutdown signal to an in-flight check", async () => {
    let observedSignal: AbortSignal | undefined;
    let releaseFetch: (() => void) | undefined;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fetcher = {
      fetch: vi.fn(async (_url: URL, signal?: AbortSignal) => {
        observedSignal = signal;
        await fetchGate;
        return { kind: "transient", reason: "network" } as const;
      }),
    };
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN, fetcher });
    const source = createSource(ctx);

    const pending = request(ctx.app)
      .post(`/api/v1/admin/sources/${source.id}/check`)
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .then((response) => response);
    await vi.waitFor(() => expect(fetcher.fetch).toHaveBeenCalledOnce());

    ctx.activity.abort();
    expect(observedSignal).toBe(ctx.activity.signal);
    expect(observedSignal?.aborted).toBe(true);
    releaseFetch?.();
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.body.outcome).toBe("transient_failure");
  });

  it("registers admin source routes and schemas in OpenAPI", async () => {
    const ctx = setup({ adminToken: ADMIN_AUTH_TOKEN });

    const response = await request(ctx.app)
      .get("/openapi.json")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body.components.securitySchemes.adminBearerAuth).toEqual({
      type: "http",
      scheme: "bearer",
    });
    expect(response.body.components.schemas.Source).toBeDefined();
    expect(response.body.components.schemas.CheckResult).toBeDefined();
    expect(response.body.paths["/api/v1/admin/sources"]).toBeDefined();
    expect(
      response.body.paths["/api/v1/admin/sources/{sourceId}"],
    ).toBeDefined();
    expect(
      response.body.paths["/api/v1/admin/sources/{sourceId}/check"],
    ).toBeDefined();
    expect(response.body.paths["/api/v1/admin/sources"].get.security).toEqual([
      { adminBearerAuth: [] },
    ]);
    expect(
      response.body.paths["/api/v1/admin/sources/{sourceId}/versions"],
    ).toBeDefined();
  });
});
