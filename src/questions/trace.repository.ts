import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "../infra/persistence/persistence.types.js";
import type { Clock } from "../shared/shared.types.js";
import type {
  QuestionTrace,
  QuestionTraceRow,
  RecordedTrace,
  TracePhase,
  TracePhaseRow,
  TraceStore,
} from "./questions.types.js";

function toPhase(row: TracePhaseRow): TracePhase {
  return {
    name: row.name,
    attempt: row.attempt,
    model: row.model,
    queueMs: row.queue_ms,
    durationMs: row.duration_ms,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
  };
}

/**
 * SQLite repository for Traces: stores one question_traces row plus one
 * trace_phases row per Phase in a single transaction, and reads recent
 * Traces back with their Phases in order. Holds no question or answer text.
 * Key methods: record, listRecent.
 */
export class TraceRepository implements TraceStore {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly clock: Clock,
  ) {}

  record(trace: QuestionTrace): void {
    const id = randomUUID();
    const insertTrace = this.database.prepare(`
      INSERT INTO question_traces (
        id, request_id, outcome, error_code, prompt_version, prompt_hash,
        retrieved_count, cited_count, top_score, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertPhase = this.database.prepare(`
      INSERT INTO trace_phases (
        trace_id, position, name, attempt, model, queue_ms, duration_ms,
        input_tokens, output_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.database.transaction(() => {
      insertTrace.run(
        id,
        trace.requestId,
        trace.outcome,
        trace.errorCode,
        trace.promptVersion,
        trace.promptHash,
        trace.retrievedCount,
        trace.citedCount,
        trace.topScore,
        this.clock.now().toISOString(),
      );
      trace.phases.forEach((phase, position) => {
        insertPhase.run(
          id,
          position,
          phase.name,
          phase.attempt,
          phase.model,
          phase.queueMs,
          phase.durationMs,
          phase.inputTokens,
          phase.outputTokens,
        );
      });
    })();
  }

  listRecent(limit: number): RecordedTrace[] {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError("Trace list limit must be a positive integer");
    }
    const traces = this.database
      .prepare<[number], QuestionTraceRow>(
        `SELECT * FROM question_traces
         ORDER BY recorded_at DESC, rowid DESC LIMIT ?`,
      )
      .all(Math.min(limit, 1000));
    const phasesOf = this.database.prepare<[string], TracePhaseRow>(
      "SELECT * FROM trace_phases WHERE trace_id = ? ORDER BY position",
    );
    return traces.map((row) => ({
      requestId: row.request_id,
      outcome: row.outcome,
      errorCode: row.error_code,
      promptVersion: row.prompt_version,
      promptHash: row.prompt_hash,
      retrievedCount: row.retrieved_count,
      citedCount: row.cited_count,
      topScore: row.top_score,
      phases: phasesOf.all(row.id).map(toPhase),
      recordedAt: row.recorded_at,
    }));
  }
}
