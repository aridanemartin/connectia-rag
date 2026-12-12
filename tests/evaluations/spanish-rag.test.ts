/**
 * Full RAG evaluation over recorded Sources.
 *
 * One shared setup registers all eight manifest Sources, runs SourceCheckService
 * and drains the real indexing worker over in-memory SQLite + disposable Qdrant.
 * Recorded mode uses local HTML and deterministic Ollama fakes; EVAL_LIVE=true
 * uses real manifest URLs and Ollama models instead. Both modes require Docker;
 * live drift is intentionally reported instead of silently falling back to fixtures.
 *
 * @vitest-environment node
 */

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  type Composition,
  createComposition,
} from "../../src/composition/composition.js";
import { loadConfig } from "../../src/config/env.js";
import type { Clock } from "../../src/shared/shared.types.js";
import { toFetchUrl } from "../../src/sources/source-url.js";
import type { FixtureSource } from "../../src/sources/sources.types.js";
import { consumerTokenEnv } from "../support/consumer-tokens.js";
import {
  type FakeOllamaServer,
  startFakeOllamaServer,
} from "../support/fake-ollama-server.js";
import { startFixtureSourceServer } from "../support/fixture-source-server.js";
import type { FixtureSourceServer } from "../support/fixture-source-server.types.js";
import {
  type QdrantTestContext,
  startQdrantTestContext,
} from "../support/qdrant-test-context.js";
import type { EvaluationQuestionsFile } from "./evaluations.types.js";

const LIVE = process.env.EVAL_LIVE === "true";
const SUITE_TIMEOUT = LIVE ? 300_000 : 180_000;
const QUESTION_TIMEOUT = LIVE ? 180_000 : 60_000;
const CHECKED_AT = "2026-11-29T10:00:00.000Z";

const manifest = JSON.parse(
  readFileSync(
    new URL("../../fixtures/sources/manifest.json", import.meta.url),
    "utf8",
  ),
) as FixtureSource[];
const questionFile = JSON.parse(
  readFileSync(
    new URL("../../fixtures/evaluations/questions.json", import.meta.url),
    "utf8",
  ),
) as EvaluationQuestionsFile;
const manifestByKey = new Map(manifest.map((source) => [source.key, source]));
const sourceKeyByVersionId = new Map<string, string>();
const fixedClock: Clock = { now: () => new Date(CHECKED_AT) };

let composition: Composition | undefined;
let fakeOllama: FakeOllamaServer | undefined;
let fixtureServer: FixtureSourceServer | undefined;
let qdrantCtx: QdrantTestContext | undefined;
let cleaned = false;

async function cleanup(): Promise<void> {
  if (cleaned) return;
  cleaned = true;
  await fixtureServer?.close().catch(() => undefined);
  await fakeOllama?.stop().catch(() => undefined);
  try {
    composition?.close();
  } catch {
    // Keep the original evaluation failure, if any.
  }
  await qdrantCtx?.stop();
}

function drift(message: string): Error {
  return new Error(`[${LIVE ? "live" : "recorded"}] ${message}`);
}

beforeAll(async () => {
  try {
    if (!LIVE) {
      fakeOllama = await startFakeOllamaServer();
      fixtureServer = await startFixtureSourceServer();
    }
    qdrantCtx = await startQdrantTestContext();

    const ollamaBaseUrl = LIVE
      ? (process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434")
      : fakeOllama?.url;
    if (!ollamaBaseUrl || (!fixtureServer && !LIVE)) {
      throw drift("No se pudo iniciar la infraestructura local requerida.");
    }
    const fixtureUrlFor = (key: string): string => {
      const server = fixtureServer;
      if (!server)
        throw drift("El servidor local de fixtures no está disponible.");
      return server.urlFor(key);
    };

    const config = loadConfig({
      ...consumerTokenEnv("test-auth-token-with-at-least-32-characters"),
      DATABASE_PATH: ":memory:",
      OLLAMA_BASE_URL: ollamaBaseUrl,
      OLLAMA_CHAT_MODEL:
        process.env.OLLAMA_CHAT_MODEL ??
        (LIVE ? "gemma3:12b" : "fake-chat-model"),
      OLLAMA_EMBEDDING_MODEL:
        process.env.OLLAMA_EMBEDDING_MODEL ??
        (LIVE ? "qwen3-embedding:0.6b" : "fake-embed-model"),
      EMBEDDING_DIMENSIONS: process.env.EMBEDDING_DIMENSIONS ?? "1024",
      QDRANT_URL: qdrantCtx.clientUrl,
      QDRANT_COLLECTION: qdrantCtx.collection,
      DEPENDENCY_TIMEOUT_MS: LIVE ? "90000" : "30000",
      QUESTION_QUEUE_TIMEOUT_MS: LIVE ? "120000" : "30000",
      RAG_TOP_K: "8",
      RAG_SCORE_THRESHOLD: "0.0",
      SOURCE_ALLOWED_HOSTS: LIVE ? undefined : "127.0.0.1",
      SOURCE_ALLOW_LOCAL_HTTP: LIVE ? undefined : "true",
      SOURCE_FETCH_TIMEOUT_MS: LIVE ? "90000" : "15000",
      INDEXING_EMBED_BATCH_SIZE: "16",
      INDEXING_LEASE_MS: "60000",
    });
    composition = createComposition(config, fixedClock);

    const keyBySourceId = new Map<string, string>();
    for (const entry of manifest) {
      const source = composition.sources.create({
        url: entry.url,
        fetchUrl: LIVE
          ? toFetchUrl(new URL(entry.url)).href
          : fixtureUrlFor(entry.key),
        kind: entry.kind,
        title: entry.title,
        academicYear: entry.academicYear,
        audience: entry.audience,
        requiresReview: false,
      });
      keyBySourceId.set(source.id, entry.key);
    }

    const checks = await composition.sourceChecks.checkAll();
    expect(checks).toHaveLength(manifest.length);
    for (const [index, check] of checks.entries()) {
      const entry = manifest[index];
      if (!entry) throw drift("Comprobación devolvió una Fuente inesperada.");
      if (check.outcome !== "new_version" || !check.versionId) {
        throw drift(
          `${entry.key} (${entry.url}): expected new_version, got ${check.outcome} (${check.reason ?? "sin detalle"}).`,
        );
      }
      const key = keyBySourceId.get(check.sourceId);
      if (!key)
        throw drift(`Version con Fuente desconocida ${check.sourceId}.`);
      sourceKeyByVersionId.set(check.versionId, key);
    }

    let completedJobs = 0;
    while ((await composition.worker.runOnce()) === "processed") {
      completedJobs += 1;
    }
    expect(completedJobs).toBe(manifest.length);

    for (const [versionId, key] of sourceKeyByVersionId) {
      const version = composition.documents.findVersion(versionId);
      if (version?.state !== "ACTIVE") {
        throw drift(
          `${key}: version ${versionId} is ${version?.state ?? "missing"}, not ACTIVE. warnings=${JSON.stringify(version?.warnings ?? [])}`,
        );
      }
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
}, SUITE_TIMEOUT);

afterAll(cleanup, 60_000);

const answerExpectations = new Map<string, RegExp[]>([
  ["cfgs-nuevo-ingreso-plazo", [/2 al 9 de julio de 2026/i]],
  [
    "cfgs-nuevo-ingreso-ya-paso",
    [/2 al 9 de julio de 2026/i, /ya ha pasado|había finalizado/i],
  ],
  ["ciberseguridad-horario", [/8:00/i, /14:00/i]],
  ["ia-big-data-duracion", [/600 horas/i]],
  ["convalidaciones-ects", [/60%/i, /ECTS/i]],
]);

for (const question of questionFile.questions) {
  it(
    `${LIVE ? "live" : "recorded"} · ${question.id}`,
    async () => {
      if (!composition) throw drift("El corpus compartido no se inicializó.");

      const allowedVersionIds = composition.lifecycle.allowedActiveVersions(
        question.audience,
      );
      const response = await composition.questionService.ask(
        question.question,
        allowedVersionIds,
        `evaluation-${question.id}`,
      );

      const trace = composition.traces
        .listRecent(1000)
        .find((entry) => entry.requestId === `evaluation-${question.id}`);
      expect(trace).toMatchObject({
        outcome: response.status,
        promptVersion: expect.any(String),
      });
      expect(trace?.phases.map((phase) => phase.name).slice(0, 2)).toEqual([
        "embed",
        "retrieve",
      ]);

      if (question.expectedStatus === "not_found") {
        expect(response).toEqual({
          status: "not_found",
          answer: null,
          citations: [],
        });
        return;
      }

      expect(response.status).toBe("found");
      expect(response.answer).not.toMatch(/https?:\/\//i);
      expect(response.citations.length).toBeGreaterThan(0);

      const citedKeys = new Set<string>();
      const citedSections = new Set<string>();
      for (const citation of response.citations) {
        const key = sourceKeyByVersionId.get(citation.versionId);
        if (!key)
          throw drift(`Cita sin Fuente registrada: ${citation.versionId}`);
        citedKeys.add(key);
        citedSections.add(citation.section);

        const source = manifestByKey.get(key);
        expect(citation.sourceUrl).toBe(source?.url);
        expect(citation.checkedAt).toBe(CHECKED_AT);
        expect(citation.section.length).toBeGreaterThan(0);
        expect(citation.sectionPath.length).toBeGreaterThan(0);
        expect(Array.isArray(citation.links)).toBe(true);
        expect(citation).not.toHaveProperty("page");
      }
      for (const key of question.expectedSourceKeys) {
        expect(citedKeys).toContain(key);
      }
      for (const section of question.expectedSections) {
        expect(citedSections).toContain(section);
      }
      for (const pattern of answerExpectations.get(question.id) ?? []) {
        expect(response.answer).toMatch(pattern);
      }
    },
    QUESTION_TIMEOUT,
  );
}
