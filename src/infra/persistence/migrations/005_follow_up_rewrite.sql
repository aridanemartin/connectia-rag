-- Follow-up questions: a question sent with earlier turns is first rewritten
-- into a standalone question, which is what gets searched and answered.
--
-- 1. The rewrite is a new Phase. SQLite cannot alter a CHECK constraint, so
--    trace_phases is rebuilt with 'rewrite' allowed and its rows copied over.
-- 2. Diagnostics keep the rewritten question next to the one the user typed;
--    it is NULL when the question was not rewritten. Like the rest of the
--    diagnostics table, it is opt-in and expires.

CREATE TABLE trace_phases_new (
  trace_id TEXT NOT NULL REFERENCES question_traces(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL
    CHECK (name IN ('rewrite', 'embed', 'retrieve', 'generate')),
  attempt INTEGER NOT NULL,
  model TEXT,
  queue_ms REAL,
  duration_ms REAL NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  PRIMARY KEY (trace_id, position)
);

INSERT INTO trace_phases_new
SELECT trace_id, position, name, attempt, model, queue_ms, duration_ms,
  input_tokens, output_tokens
FROM trace_phases;

DROP TABLE trace_phases;

ALTER TABLE trace_phases_new RENAME TO trace_phases;

ALTER TABLE diagnostics ADD COLUMN searched_question TEXT;
