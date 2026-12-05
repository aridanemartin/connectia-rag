import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { type AddressInfo, createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppDependencies, createApp } from "../../src/api/app.js";
import { loadConfig } from "../../src/config/env.js";
import {
  createIndexingComposition,
  type IndexingComposition,
} from "../../src/documents/indexing.service.js";
import { startServer } from "../../src/server.js";
import { consumerTokenEnv } from "../support/consumer-tokens.js";

const AUTH_TOKEN = "test-auth-token-with-at-least-32-characters";
const ADMIN_AUTH_TOKEN = "test-admin-token-with-at-least-32-characters";
const roots: string[] = [];

describe("production server lifecycle", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
    );
  });

  it("migrates, injects one composition and closes it exactly once", async () => {
    const root = await mkdtemp(join(tmpdir(), "connectia-server-lifecycle-"));
    roots.push(root);
    const config = {
      ...loadConfig({
        ...consumerTokenEnv(AUTH_TOKEN),
        DATABASE_PATH: join(root, "connectia.sqlite"),
      }),
      PORT: 0,
    };
    let factoryCalls = 0;
    let closeCalls = 0;
    let composition: IndexingComposition | undefined;
    let appDependencies: Partial<AppDependencies> | undefined;
    const createComposition = (productionConfig: typeof config) => {
      factoryCalls += 1;
      const owned = createIndexingComposition(productionConfig);
      const close = owned.close.bind(owned);
      composition = {
        ...owned,
        close: () => {
          closeCalls += 1;
          close();
        },
      };
      return composition;
    };
    const createApplication = (dependencies: Partial<AppDependencies>) => {
      appDependencies = dependencies;
      expect(composition).toBeDefined();
      expect(
        composition?.database
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('indexing_jobs', 'sources') ORDER BY name",
          )
          .all(),
      ).toEqual([{ name: "indexing_jobs" }, { name: "sources" }]);
      return createApp({
        ...dependencies,
        logger: pino({ level: "silent" }),
      });
    };
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const priorSignalHandlers = new Set(process.listeners("SIGTERM"));

    const runtime = await startServer({
      config,
      createComposition,
      createApplication,
      registerSignalHandlers: true,
      shutdownTimeoutMs: 250,
    });
    try {
      expect(factoryCalls).toBe(1);
      expect(appDependencies?.lifecycle).toBe(composition?.lifecycle);
      const adminDependencies = appDependencies?.admin;
      expect(adminDependencies).toBeDefined();
      if (!adminDependencies) throw new Error("Missing admin dependencies");
      expect(adminDependencies.sources).toBe(composition?.sources);
      expect(adminDependencies.documents).toBe(composition?.documents);
      expect(adminDependencies.sourceChecks).toBe(composition?.sourceChecks);
      expect(adminDependencies.database).toBe(composition?.database);
      const changedCheck = vi
        .spyOn(adminDependencies.sourceChecks, "check")
        .mockRejectedValue(new Error("contained check failure"));
      expect(() =>
        adminDependencies.onSourceChanged("source-id"),
      ).not.toThrow();
      await vi.waitFor(() => {
        expect(changedCheck).toHaveBeenCalledWith(
          "source-id",
          expect.any(AbortSignal),
        );
      });
      expect(runtime.composition).toBe(composition);
      expect(runtime.activity).toBeDefined();
      expect(appDependencies?.activity).toBe(runtime.activity);
      expect(runtime.server.listening).toBe(true);

      const address = runtime.server.address() as AddressInfo;
      const activeSocket = createConnection({
        host: "127.0.0.1",
        port: address.port,
      });
      await once(activeSocket, "connect");
      activeSocket.write(
        "POST /api/v1/questions HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 10\r\n\r\n{",
      );
      const signalHandler = process
        .listeners("SIGTERM")
        .find((listener) => !priorSignalHandlers.has(listener));
      expect(signalHandler).toBeDefined();
      const shutdownStartedAt = Date.now();
      signalHandler?.("SIGTERM");
      await Promise.all([runtime.shutdown(), runtime.shutdown()]);

      expect(Date.now() - shutdownStartedAt).toBeLessThan(1_000);
      expect(closeCalls).toBe(1);
      expect(process.listeners("SIGTERM")).not.toContain(signalHandler);
      expect(() => composition?.database.prepare("SELECT 1").get()).toThrow();
      activeSocket.destroy();
    } finally {
      await runtime.shutdown();
    }
  });

  it("checks zero sources at startup and triggers exactly the created Source IDs", async () => {
    const root = await mkdtemp(join(tmpdir(), "connectia-server-lifecycle-"));
    roots.push(root);
    const config = {
      ...loadConfig({
        ...consumerTokenEnv(AUTH_TOKEN),
        ADMIN_AUTH_TOKEN,
        DATABASE_PATH: join(root, "connectia.sqlite"),
      }),
      PORT: 0,
    };
    const owned = createIndexingComposition(config);
    const checkAll = vi
      .spyOn(owned.sourceChecks, "checkAll")
      .mockResolvedValue([]);
    const check = vi
      .spyOn(owned.sourceChecks, "check")
      .mockImplementationOnce(async (sourceId) => ({
        sourceId,
        outcome: "unchanged",
        versionId: null,
        reason: null,
      }))
      .mockRejectedValueOnce(new Error("contained check failure"));
    const createApplication = (dependencies: Partial<AppDependencies>) =>
      createApp({ ...dependencies, logger: pino({ level: "silent" }) });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const runtime = await startServer({
      config,
      createComposition: () => owned,
      createApplication,
      registerSignalHandlers: false,
      shutdownTimeoutMs: 250,
    });

    try {
      expect(check).not.toHaveBeenCalled();
      const first = await request(runtime.server)
        .post("/api/v1/admin/sources")
        .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
        .send({
          url: "https://sites.google.com/ieselrincon.es/first/inicio",
          title: "First",
          academicYear: "2026-2027",
          audience: "guest",
        });
      expect(first.status).toBe(201);
      await vi.waitFor(() =>
        expect(check).toHaveBeenCalledWith(
          first.body.id,
          expect.any(AbortSignal),
        ),
      );

      const second = await request(runtime.server)
        .post("/api/v1/admin/sources")
        .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
        .send({
          url: "https://sites.google.com/ieselrincon.es/second/inicio",
          title: "Second",
          academicYear: "2026-2027",
          audience: "guest",
        });
      expect(second.status).toBe(201);
      await vi.waitFor(() =>
        expect(check).toHaveBeenCalledWith(
          second.body.id,
          expect.any(AbortSignal),
        ),
      );
      await runtime.shutdown();

      expect(check).toHaveBeenCalledTimes(2);
      expect(checkAll).toHaveBeenCalledOnce();
    } finally {
      await runtime.shutdown();
    }
  });

  it("closes the owned composition once when startup recovery fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "connectia-server-lifecycle-"));
    roots.push(root);
    const config = {
      ...loadConfig({
        ...consumerTokenEnv(AUTH_TOKEN),
        DATABASE_PATH: join(root, "connectia.sqlite"),
      }),
      PORT: 0,
    };
    const owned = createIndexingComposition(config);
    let closeCalls = 0;
    const composition: IndexingComposition = {
      ...owned,
      recoverExpiredJobs: () => {
        throw new Error("private startup recovery failure");
      },
      close: () => {
        closeCalls += 1;
        owned.close();
      },
    };

    await expect(
      startServer({
        config,
        createComposition: () => composition,
        registerSignalHandlers: false,
      }),
    ).rejects.toThrow("private startup recovery failure");

    expect(closeCalls).toBe(1);
    expect(() => composition.database.prepare("SELECT 1").get()).toThrow();
  });
});
