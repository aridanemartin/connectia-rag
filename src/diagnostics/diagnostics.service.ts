import { randomUUID } from "node:crypto";
import type { Clock, DiagnosticsRecorder } from "../shared/shared.types.js";

import type {
  DiagnosticEntry,
  DiagnosticRecordInput,
  DiagnosticsServiceOptions,
  DiagnosticsStore,
} from "./diagnostics.types.js";

/**
 * Records and manages opt-in diagnostics entries with a TTL: stores
 * question/answer records, purges expired entries, and lists recent ones.
 * Key methods: record, purgeExpired, listRecent.
 */
export class DiagnosticsService implements DiagnosticsRecorder {
  private readonly repository: DiagnosticsStore;
  private readonly enabled: boolean;
  private readonly ttlMs: number;
  private readonly clock: Clock;

  constructor(options: DiagnosticsServiceOptions) {
    this.repository = options.repository;
    this.enabled = options.enabled;
    this.ttlMs = options.ttlHours * 3_600_000;
    this.clock = options.clock;
  }

  async record(entry: DiagnosticRecordInput): Promise<void> {
    if (!this.enabled) {
      return;
    }
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + this.ttlMs);
    this.repository.insert({
      id: randomUUID(),
      requestId: entry.requestId,
      question: entry.question,
      searchedQuestion: entry.searchedQuestion ?? null,
      answer: entry.answer,
      retrievedChunkIds: entry.retrievedChunkIds,
      expiresAt,
    });
  }

  async purgeExpired(): Promise<number> {
    return this.repository.purgeExpired();
  }

  async listRecent(limit: number): Promise<DiagnosticEntry[]> {
    return this.repository.listRecent(limit);
  }
}
