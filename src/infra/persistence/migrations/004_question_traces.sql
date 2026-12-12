-- Traces: how each question was answered, always on and text-free.
--
-- One row per question in `question_traces` (attribution and outcome) and one
-- row per Phase in `trace_phases` (model, queue wait, duration, tokens). No
-- column holds question or answer text or chunk identifiers: those live only
-- in the opt-in, expiring `diagnostics` table, joined by request_id.

CREATE TABLE question_traces (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  outcome TEXT NOT NULL
    CHECK (outcome IN ('found', 'not_found', 'ambiguous', 'error')),
  error_code TEXT,
  prompt_version TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  retrieved_count INTEGER NOT NULL,
  cited_count INTEGER NOT NULL,
  top_score REAL,
  recorded_at TEXT NOT NULL
);

CREATE INDEX question_traces_recent
ON question_traces(recorded_at DESC);

CREATE INDEX question_traces_by_request
ON question_traces(request_id);

CREATE TABLE trace_phases (
  trace_id TEXT NOT NULL REFERENCES question_traces(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL CHECK (name IN ('embed', 'retrieve', 'generate')),
  attempt INTEGER NOT NULL,
  model TEXT,
  queue_ms REAL,
  duration_ms REAL NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  PRIMARY KEY (trace_id, position)
);
