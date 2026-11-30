-- Audiences become `guest` and `teacher` (teacher sees what guest sees).
--
-- `externo` and `alumno` map to `guest`; `profesor` maps to `teacher`.
-- SQLite cannot alter a CHECK constraint, so `sources` is rebuilt. Dropping
-- `sources` would cascade-delete `indexing_jobs` (ON DELETE CASCADE), so the
-- jobs are copied aside and the table is recreated after the rebuild.

CREATE TEMP TABLE indexing_jobs_backup AS SELECT * FROM indexing_jobs;

DROP TABLE indexing_jobs;

CREATE TABLE sources_new (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL UNIQUE REFERENCES documents(id) ON DELETE RESTRICT,
  url TEXT NOT NULL,
  fetch_url TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('google_sites', 'google_doc')),
  academic_year TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('guest', 'teacher')),
  requires_review INTEGER NOT NULL DEFAULT 0 CHECK (requires_review IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'failing', 'error')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_failure_reason TEXT,
  last_checked_at TEXT,
  last_success_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO sources_new (
  id, document_id, url, fetch_url, kind, academic_year, audience,
  requires_review, status, consecutive_failures, last_failure_reason,
  last_checked_at, last_success_at, created_at, updated_at
)
SELECT
  id, document_id, url, fetch_url, kind, academic_year,
  CASE audience WHEN 'profesor' THEN 'teacher' ELSE 'guest' END,
  requires_review, status, consecutive_failures, last_failure_reason,
  last_checked_at, last_success_at, created_at, updated_at
FROM sources;

DROP TABLE sources;

ALTER TABLE sources_new RENAME TO sources;

CREATE INDEX sources_by_audience
ON sources(audience, document_id);

CREATE TABLE indexing_jobs (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE RESTRICT,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  extracted_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  stage TEXT NOT NULL,
  progress INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_owner TEXT,
  lease_until TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

INSERT INTO indexing_jobs SELECT * FROM indexing_jobs_backup;

DROP TABLE indexing_jobs_backup;

CREATE INDEX leasable_indexing_jobs
ON indexing_jobs(status, lease_until, created_at);

CREATE INDEX indexing_jobs_by_source
ON indexing_jobs(source_id);
