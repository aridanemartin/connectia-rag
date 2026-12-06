-- URL Sources replace PDF upload (ADR 0001).
--
-- 1. Every non-archived version was indexed from an uploaded PDF and has no
--    Source; archive them and schedule the removal of their vectors.
-- 2. Indexing jobs now carry the extracted document of a Source instead of
--    a temporary PDF path, so the table is recreated (pending upload jobs
--    are dropped; their versions were archived above).
-- 3. Versions record their text length and reviewer warnings.
-- 4. New `sources` table, one per Document.

CREATE TEMP TABLE legacy_versions AS
SELECT id FROM document_versions WHERE state <> 'ARCHIVED';

UPDATE document_versions
SET state = 'ARCHIVED',
    archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (SELECT id FROM legacy_versions);

INSERT INTO vector_cleanup_jobs (
  id, version_id, status, attempts, available_at, created_at, updated_at
)
SELECT
  lower(
    hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
    substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) ||
    substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
  ),
  id,
  'queued',
  0,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM legacy_versions
WHERE true
ON CONFLICT(version_id) DO NOTHING;

DROP TABLE legacy_versions;

ALTER TABLE document_versions
ADD COLUMN text_length INTEGER NOT NULL DEFAULT 0;

ALTER TABLE document_versions
ADD COLUMN warnings TEXT NOT NULL DEFAULT '[]';

CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL UNIQUE REFERENCES documents(id) ON DELETE RESTRICT,
  url TEXT NOT NULL,
  fetch_url TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('google_sites', 'google_doc')),
  academic_year TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('externo', 'alumno', 'profesor')),
  requires_review INTEGER NOT NULL DEFAULT 0 CHECK (requires_review IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'failing', 'error')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_failure_reason TEXT,
  last_checked_at TEXT,
  last_success_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX sources_by_audience
ON sources(audience, document_id);

DROP TABLE indexing_jobs;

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

CREATE INDEX leasable_indexing_jobs
ON indexing_jobs(status, lease_until, created_at);

CREATE INDEX indexing_jobs_by_source
ON indexing_jobs(source_id);
