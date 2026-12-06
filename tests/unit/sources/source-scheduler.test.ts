import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../../src/config/env.js";
import type { Clock } from "../../../src/shared/shared.types.js";
import { SourceScheduler } from "../../../src/sources/source-scheduler.js";
import type { CheckResult } from "../../../src/sources/sources.types.js";
import { consumerTokenEnv } from "../../support/consumer-tokens.js";

const clock: Clock = { now: () => new Date("2026-11-29T10:00:00.000Z") };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function result(sourceId: string): CheckResult {
  return {
    sourceId,
    outcome: "unchanged",
    versionId: null,
    reason: null,
  };
}

describe("SourceScheduler", () => {
  it("uses the exact hourly default interval", () => {
    expect(
      loadConfig(
        consumerTokenEnv("test-auth-token-with-at-least-32-characters"),
      ).SOURCE_CHECK_INTERVAL_MS,
    ).toBe(3_600_000);
  });

  it("checks immediately and at every interval", async () => {
    vi.useFakeTimers();
    const intervalMs = 1_000;
    const checkAll = vi.fn().mockResolvedValue([]);
    const scheduler = new SourceScheduler({
      checks: { checkAll, check: vi.fn() },
      intervalMs,
      clock,
    });
    const controller = new AbortController();

    const running = scheduler.start(controller.signal);
    expect(checkAll).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(intervalMs);
    expect(checkAll).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(intervalMs);
    expect(checkAll).toHaveBeenCalledTimes(3);
    controller.abort();
    await running;
  });

  it("never overlaps checkAll and settles a blocked run on abort", async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<CheckResult[]>();
    const checkAll = vi.fn().mockImplementationOnce(() => first.promise);
    const scheduler = new SourceScheduler({
      checks: { checkAll, check: vi.fn() },
      intervalMs: 1_000,
      clock,
    });
    const controller = new AbortController();
    const running = scheduler.start(controller.signal);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(checkAll).toHaveBeenCalledOnce();

    controller.abort();
    first.resolve([]);
    await expect(running).resolves.toBeUndefined();
    expect(checkAll).toHaveBeenCalledOnce();
  });

  it("runs one check per trigger and ignores triggers after abort", async () => {
    const check = vi.fn(async (sourceId: string) => result(sourceId));
    const scheduler = new SourceScheduler({
      checks: { checkAll: vi.fn().mockResolvedValue([]), check },
      intervalMs: 3_600_000,
      clock,
    });
    const controller = new AbortController();
    const running = scheduler.start(controller.signal);

    scheduler.trigger("source-a");
    await vi.waitFor(() =>
      expect(check).toHaveBeenCalledWith("source-a", controller.signal),
    );

    controller.abort();
    await running;
    scheduler.trigger("source-b");

    expect(check).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalledWith("source-b", controller.signal);
  });

  it("waits for triggered work to settle after abort before resolving", async () => {
    const triggered = Promise.withResolvers<CheckResult>();
    const check = vi.fn(() => triggered.promise);
    const scheduler = new SourceScheduler({
      checks: { checkAll: vi.fn().mockResolvedValue([]), check },
      intervalMs: 3_600_000,
      clock,
    });
    const controller = new AbortController();
    const running = scheduler.start(controller.signal);
    scheduler.trigger("source-a");
    await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());

    let settled = false;
    void running.then(() => {
      settled = true;
    });
    controller.abort();
    await Promise.resolve();
    expect(settled).toBe(false);

    triggered.resolve(result("source-a"));
    await expect(running).resolves.toBeUndefined();
    expect(settled).toBe(true);
  });

  it("contains check and checkAll rejections without settling early", async () => {
    const check = vi.fn().mockRejectedValue(new Error("private failure"));
    const checkAll = vi.fn().mockRejectedValue(new Error("periodic failure"));
    const scheduler = new SourceScheduler({
      checks: { checkAll, check },
      intervalMs: 3_600_000,
      clock,
    });
    const controller = new AbortController();
    const running = scheduler.start(controller.signal);
    scheduler.trigger("source-a");
    await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());

    controller.abort();
    await expect(running).resolves.toBeUndefined();
    expect(scheduler).toBeDefined();
  });
});
