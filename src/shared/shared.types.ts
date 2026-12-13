export interface Clock {
  now(): Date;
}

export interface DiagnosticsRecorder {
  record(entry: {
    requestId: string;
    question: string;
    /** The rewritten question that was searched; null if not rewritten. */
    searchedQuestion?: string | null;
    answer: string | null;
    retrievedChunkIds: string[];
  }): Promise<void>;
}

/**
 * In-flight activity tracking used for graceful shutdown; implemented by
 * ActivityTracker.
 */
export interface ActivityTracking {
  readonly signal: AbortSignal;
  readonly activeCount: number;
  stopAccepting(): void;
  abort(): void;
  begin(): () => void;
  run<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
  waitForIdle(): Promise<void>;
}
