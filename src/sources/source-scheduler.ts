import type {
  SourceSchedule,
  SourceSchedulerDependencies,
} from "./sources.types.js";

function abortAwareDelay(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    if (signal.aborted) {
      finish();
      return;
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Schedules hourly Comprobaciones and on-demand single-Source checks. Periodic
 * runs never overlap; triggered checks are contained and fully settled before
 * an aborted start() resolves, allowing SQLite to close safely afterwards.
 */
export class SourceScheduler implements SourceSchedule {
  private readonly triggered = new Set<Promise<unknown>>();
  private stopped = false;
  private currentSignal: AbortSignal | undefined;

  constructor(private readonly deps: SourceSchedulerDependencies) {}

  async start(signal: AbortSignal): Promise<void> {
    this.currentSignal = signal;
    try {
      if (!signal.aborted) {
        await this.checkAllContained(signal);
      }
      while (!signal.aborted) {
        const dueAt = this.deps.clock.now().getTime() + this.deps.intervalMs;
        await abortAwareDelay(
          Math.max(0, dueAt - this.deps.clock.now().getTime()),
          signal,
        );
        if (!signal.aborted) {
          await this.checkAllContained(signal);
        }
      }
    } finally {
      this.stopped = true;
      await Promise.allSettled([...this.triggered]);
    }
  }

  trigger(sourceId: string): void {
    if (this.stopped) {
      return;
    }
    const operation = this.deps.checks
      .check(sourceId, this.currentSignal)
      .catch(() => undefined);
    this.triggered.add(operation);
    void operation.finally(() => {
      this.triggered.delete(operation);
    });
  }

  private async checkAllContained(signal: AbortSignal): Promise<void> {
    try {
      await this.deps.checks.checkAll(signal);
    } catch {
      // A failed periodic batch must not take down the scheduler loop.
    }
  }
}
