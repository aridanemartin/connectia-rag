import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/api/app.js";
import { AppError } from "../../src/api/errors.js";
import { loadConfig } from "../../src/config/env.js";
import {
  createIndexingComposition,
  type IndexingComposition,
} from "../../src/documents/indexing.service.js";
import { startServer } from "../../src/server.js";
import { consumerTokenEnv } from "../support/consumer-tokens.js";

const AUTH_TOKEN = "test-auth-token-with-at-least-32-characters";
const roots: string[] = [];

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: (value) => resolvePromise?.(value),
  };
}

/** Route work under test: receives the server's shared activity signal. */
type ActivityAwareAsk = (signal: AbortSignal) => Promise<unknown>;

const notFoundAnswer = {
  status: "not_found",
  answer: "No se ha encontrado información.",
  citations: [],
};

async function startActivityServer(
  ask: ActivityAwareAsk,
  options: {
    shutdownTimeoutMs: number;
    shutdownAbortGraceMs: number;
    customize?: (composition: IndexingComposition) => void;
  },
) {
  const root = await mkdtemp(join(tmpdir(), "connectia-server-activity-"));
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
  const closed = deferred<void>();
  let activitySignal: AbortSignal | undefined;
  const composition: IndexingComposition = {
    ...owned,
    questionService: {
      ask: () => ask(activitySignal ?? new AbortController().signal),
    } as unknown as IndexingComposition["questionService"],
    close: () => {
      closeCalls += 1;
      owned.close();
      closed.resolve();
    },
  };
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  options.customize?.(composition);
  const runtime = await startServer({
    config,
    createComposition: () => composition,
    createApplication: (dependencies) =>
      createApp({
        ...dependencies,
        logger: pino({ level: "silent" }),
      }),
    registerSignalHandlers: false,
    ...options,
  });
  activitySignal = runtime.activity.signal;
  const send = () =>
    request(runtime.server)
      .post("/api/v1/questions")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`)
      .send({ question: "¿Cuándo termina la matrícula?" });
  return {
    closeCalls: () => closeCalls,
    closed: closed.promise,
    composition,
    runtime,
    send,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("production route activity shutdown", () => {
  it("drains ordinary route work before closing without aborting it", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let receivedSignal: AbortSignal | undefined;
    const context = await startActivityServer(
      async (signal) => {
        receivedSignal = signal;
        entered.resolve();
        await release.promise;
        return notFoundAnswer;
      },
      { shutdownTimeoutMs: 500, shutdownAbortGraceMs: 500 },
    );
    const response = context.send();
    const responseOutcome = response.then(
      (value) => value,
      (error: unknown) => error,
    );
    await entered.promise;

    const firstShutdown = context.runtime.shutdown();
    const repeatedShutdown = context.runtime.shutdown();
    expect(context.closeCalls()).toBe(0);
    release.resolve();
    const accepted = await responseOutcome;
    await Promise.all([firstShutdown, repeatedShutdown]);

    expect(receivedSignal).toBeDefined();
    expect(receivedSignal?.aborted).toBe(false);
    expect(accepted).toMatchObject({ status: 200 });
    expect(context.closeCalls()).toBe(1);
  });

  it("aborts at the deadline but closes only after the route settles", async () => {
    const entered = deferred<void>();
    const abortObserved = deferred<void>();
    const settle = deferred<void>();
    let receivedSignal: AbortSignal | undefined;
    const context = await startActivityServer(
      async (signal) => {
        receivedSignal = signal;
        entered.resolve();
        if (!signal.aborted) {
          await new Promise<void>((resolveAbort) => {
            signal.addEventListener("abort", () => resolveAbort(), {
              once: true,
            });
          });
        }
        abortObserved.resolve();
        await settle.promise;
        throw new AppError(
          503,
          "QUESTION_ABORTED",
          "La pregunta se ha cancelado.",
        );
      },
      { shutdownTimeoutMs: 10, shutdownAbortGraceMs: 500 },
    );
    const responseOutcome = context.send().then(
      (value) => value,
      (error: unknown) => error,
    );
    await entered.promise;

    const shutdown = context.runtime.shutdown();
    const firstOutcome = await Promise.race([
      abortObserved.promise.then(() => "aborted" as const),
      shutdown.then(() => "shutdown" as const),
    ]);
    const closeCallsWhileActive = context.closeCalls();
    settle.resolve();
    await shutdown;
    await responseOutcome;

    expect(firstOutcome).toBe("aborted");
    expect(receivedSignal?.aborted).toBe(true);
    expect(closeCallsWhileActive).toBe(0);
    expect(context.closeCalls()).toBe(1);
  });

  it("rejects bounded shutdown without closing active non-cooperative work, then closes on idle", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const schedulerRelease = deferred<void>();
    let schedulerSettled = false;
    let closedBeforeSchedulerSettled = false;
    const context = await startActivityServer(
      async () => {
        entered.resolve();
        await release.promise;
        throw new AppError(
          503,
          "QUESTION_ABORTED",
          "La pregunta se ha cancelado.",
        );
      },
      {
        shutdownTimeoutMs: 10,
        shutdownAbortGraceMs: 10,
        customize: (composition) => {
          composition.scheduler = {
            start: (signal: AbortSignal) =>
              new Promise<void>((resolveStart) => {
                signal.addEventListener(
                  "abort",
                  () => {
                    void schedulerRelease.promise.then(() => {
                      schedulerSettled = true;
                      resolveStart();
                    });
                  },
                  { once: true },
                );
              }),
            trigger: vi.fn(),
          } as unknown as IndexingComposition["scheduler"];
          const previousClose = composition.close;
          composition.close = () => {
            if (!schedulerSettled) {
              closedBeforeSchedulerSettled = true;
            }
            previousClose();
          };
        },
      },
    );
    const responseOutcome = context.send().then(
      (value) => value,
      (error: unknown) => error,
    );
    await entered.promise;

    const shutdownOutcome = await context.runtime.shutdown().then(
      () => ({ resolved: true as const, error: undefined }),
      (error: unknown) => ({ resolved: false as const, error }),
    );
    const closeCallsAtRejection = context.closeCalls();
    schedulerRelease.resolve();
    release.resolve();
    await context.closed;
    await responseOutcome;

    expect(shutdownOutcome.resolved).toBe(false);
    expect(shutdownOutcome.error).toMatchObject({
      name: "ShutdownActivityTimeoutError",
    });
    expect(closeCallsAtRejection).toBe(0);
    expect(closedBeforeSchedulerSettled).toBe(false);
    expect(context.closeCalls()).toBe(1);
  });

  it("waits for worker and scheduler loops to exit before closing the database", async () => {
    const root = await mkdtemp(join(tmpdir(), "connectia-server-worker-"));
    roots.push(root);
    const config = {
      ...loadConfig({
        ...consumerTokenEnv(AUTH_TOKEN),
        DATABASE_PATH: join(root, "connectia.sqlite"),
      }),
      PORT: 0,
    };
    const owned = createIndexingComposition(config);
    const workerRelease = deferred<void>();
    const schedulerRelease = deferred<void>();
    let workerSettled = false;
    let schedulerSettled = false;
    let closedBeforeWorkerSettled = false;
    let closedBeforeSchedulerSettled = false;
    let closeCalls = 0;
    const composition: IndexingComposition = {
      ...owned,
      worker: {
        start: (signal: AbortSignal) =>
          new Promise<void>((resolveStart) => {
            signal.addEventListener(
              "abort",
              () => {
                void workerRelease.promise.then(() => {
                  workerSettled = true;
                  resolveStart();
                });
              },
              { once: true },
            );
          }),
      } as IndexingComposition["worker"],
      scheduler: {
        start: (signal: AbortSignal) =>
          new Promise<void>((resolveStart) => {
            signal.addEventListener(
              "abort",
              () => {
                void schedulerRelease.promise.then(() => {
                  schedulerSettled = true;
                  resolveStart();
                });
              },
              { once: true },
            );
          }),
        trigger: vi.fn(),
      } as unknown as IndexingComposition["scheduler"],
      close: () => {
        if (!schedulerSettled) {
          closedBeforeSchedulerSettled = true;
        }
        closeCalls += 1;
        if (!workerSettled) {
          closedBeforeWorkerSettled = true;
        }
        owned.close();
      },
    };
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const runtime = await startServer({
      config,
      createComposition: () => composition,
      createApplication: (dependencies) =>
        createApp({
          ...dependencies,
          logger: pino({ level: "silent" }),
        }),
      registerSignalHandlers: false,
      shutdownTimeoutMs: 500,
      shutdownAbortGraceMs: 500,
    });

    const shutdownPromise = runtime.shutdown();
    // Give shutdown() a chance to reach the point where it would close the
    // composition, without our fake worker having settled yet.
    await new Promise((resolveTick) => setImmediate(resolveTick));
    expect(closeCalls).toBe(0);
    workerRelease.resolve();
    schedulerRelease.resolve();
    await shutdownPromise;

    expect(closeCalls).toBe(1);
    expect(closedBeforeWorkerSettled).toBe(false);
    expect(closedBeforeSchedulerSettled).toBe(false);
  });
});
