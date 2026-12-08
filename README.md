# connectia-rag

Teacher-owned, Spanish-only RAG service for the Connectia course project. Sources are read directly from institutional Google Sites and Google Docs, kept up to date with scheduled Comprobaciones, indexed by section in Qdrant, and cited with their original URL.

## Prerequisites

- Docker Engine 27.x and Docker Compose plugin v2.x
- Node.js 24.x (for development without Docker)
- Git
- Ubuntu Server 24.04 LTS or compatible Linux
- At least 8 GB RAM and 4 CPU cores (for `gemma3:12b`)

```bash
git clone https://github.com/aridanemartin/connectia-rag.git
cd connectia-rag
```

---

## 1. Configuration

Copy `.env.example` to `.env` and set two strong **consumer tokens** (32 characters or more each, different from each other): `GUEST_AUTH_TOKEN` and `TEACHER_AUTH_TOKEN`. The token sets the maximum audience a consumer may declare (see [ADR 0002](docs/adr/0002-el-token-de-consumidor-fija-la-audiencia-maxima.md)): the guest token may only ask with `"audience": "guest"`, and asking as `teacher` with it returns `403 AUDIENCE_NOT_ALLOWED`; the teacher token may ask as either. An independent `ADMIN_AUTH_TOKEN` is optional but required to use the admin API and the Bruno Admin collection. If configured, it must also be at least 32 characters and **different** from both consumer tokens.

```bash
cp .env.example .env
```

Consumer tokens and the admin token are never interchangeable. Without `ADMIN_AUTH_TOKEN`, every `/api/v1/admin` request returns 404. `AUTH_DISABLED=true` never opens admin or public HTTP endpoints.

Sources use `SOURCE_ALLOWED_HOSTS`, fetch timeouts, maximum response bytes, failure thresholds, and a fixed hourly interval configured through the six `SOURCE_*` values in `.env.example`. The default allow-list is Google Sites, Google Docs, and `*.googleusercontent.com`.

For local HTTP development with Caddy, keep `SITE_ADDRESS=:80`.

---

## 2. Stack startup

Start the complete stack:

```bash
docker compose up -d --build
```

This starts five services: `api` (Express), `ollama`, `model-init`, `qdrant`, and `caddy`. Only Caddy exposes production HTTP ports. API, Ollama, and Qdrant remain internal to Compose. Logs are available with:

```bash
docker compose logs -f api
```

---

## 3. Model warmup

The initial `model-init` run downloads `gemma3:12b` and `qwen3-embedding:0.6b`. It may take several minutes; the API remains unready until models are healthy.

```bash
npm run wait:models
curl http://localhost:11434/api/tags
curl http://localhost/health/ready
```

Use `/health/live` for liveness and `/health/ready` for SQLite, Qdrant, collection dimensions, Ollama, embedding-model, and chat-model readiness.

---

## 4. Source registration

Review the real Sources in `fixtures/sources/manifest.json` (eight institutional URLs for `2026-2027`). Then configure `adminToken` in Bruno's local environment to your distinct admin secret and run each request in `bruno/Admin/Seed` once. All eight Sources use audience `guest`.

```text
bruno/Admin/Seed/
├── 01 - matricula-ciclos.bru
├── 02 - matricula-eso-bachillerato.bru
├── 03 - matricula-ib.bru
├── 04 - curso-videojuegos.bru
├── 05 - curso-python.bru
├── 06 - curso-ciberseguridad.bru
├── 07 - curso-ia-big-data.bru
└── 08 - convalidaciones.bru
```

Equivalent direct registration:

```bash
curl -X POST http://localhost/api/v1/admin/sources \
  -H "Authorization: Bearer $(grep '^ADMIN_AUTH_TOKEN=' .env | cut -d= -f2)" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://sites.google.com/ieselrincon.es/ciberseguridad/inicio","title":"Curso de Especialización en Ciberseguridad en Entornos de las Tecnologías de la Información","academicYear":"2026-2027","audience":"guest","requiresReview":false}'
```

Google Docs edit URLs (including `?tab=…#heading=…`) are normalized to `export?format=html`. Duplicate normalized forms return `409 SOURCE_ALREADY_REGISTERED`; unrelated URLs return `SOURCE_URL_UNSUPPORTED`, and a configured host outside the allow-list returns `SOURCE_HOST_NOT_ALLOWED`.

Inspect registrations with `GET /api/v1/admin/sources`. Copy a returned `id` into `{{sourceId}}` in Bruno; IDs are runtime state, not fixture constants.

---

## 5. Indexing

On startup the scheduler runs one Comprobación, then repeats it every `SOURCE_CHECK_INTERVAL_MS` (3,600,000 ms by default). Creating or changing a Source's normalized fetch URL triggers one too. Manual updates use `POST /api/v1/admin/sources/:sourceId/check`. Check results are synchronous and report `new_version`, `unchanged`, `in_progress`, or a classified failure.

The exact ingestion sequence is:

1. **Comprobación, descarga segura y extracción:** validate HTTPS, host, redirects, resolved IP, response class, timeout, and size. Extract meaningful headings, paragraphs, list items, links, and image alt text from Google Sites/Docs.
2. **hash normalizado y trabajo de indexación:** normalize Unicode, whitespace, controls, and source text; include related link URLs. If the hash changed, create a Version in `INDEXING` and enqueue one trabajo de indexación with the extracted document as JSON. Unchanged content only updates `lastSuccessAt`/check metadata.
3. **Troceo por secciones:** `SectionChunker` creates deterministic section chunks. Small sections merge with siblings, long ones split at block boundaries with safe overlap, and bare URLs move from chunk text into related links. Image-only and missing-section warnings never disappear silently.
4. **Embeddings con prefijo:** generate batched Ollama embeddings from `Título › Sección padre › Sección` plus two newlines and the chunk text. Each chunk has a stable UUIDv5 point ID based on `versionId:chunkIndex`.
5. **Almacenamiento del payload de Qdrant:** store the vector and canonical payload with `documentId`, `versionId`, `documentTitle`, `academicYear`, `sectionPath`, required `section`, `chunkIndex`, `contentHash`, `text`, and `links`. No page field, point ID, or embeddingText belongs in the payload.
6. **READY y política de activación:** persist chunker and policy warnings, then mark the candidate `READY`. Auto-activate only when it has sections, does not shrink text by more than 50%, has no detected academic-year mismatch, and does not require review. The previous ACTIVE Version is immediately archived and its cleanup queued; an `IMAGE_ONLY_SECTION` warning alone does not prevent activation.

Use `GET /api/v1/admin/sources/:sourceId/versions` to inspect state and warnings. Recorded transient failures retain ACTIVE content; persistent failures are archived only after the configured threshold.

---

## 6. Activation

Inspect section views or candidate changes:

```bash
curl -H "Authorization: Bearer $(grep '^ADMIN_AUTH_TOKEN=' .env | cut -d= -f2)" \
  http://localhost/api/v1/admin/versions/<versionId>/chunks

curl -H "Authorization: Bearer $(grep '^ADMIN_AUTH_TOKEN=' .env | cut -d= -f2)" \
  http://localhost/api/v1/admin/versions/<versionId>/diff
```

The diff compares the target with the same document's ACTIVE Version, pairing repeated section paths by occurrence. It reports added, removed, changed-before/after, and unchanged chunks; the first Version has no comparison target and everything is added.

Approve a READY Version:

```bash
ADMIN_TOKEN=$(grep '^ADMIN_AUTH_TOKEN=' .env | cut -d= -f2)
curl -X POST http://localhost/api/v1/admin/versions/<versionId>/activate \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Response: `{ documentId, versionId, state: "ACTIVE" }`. The operation replaces any previous sibling ACTIVE Version; a non-READY target returns `VERSION_NOT_READY`, and an unknown Version returns `VERSION_NOT_FOUND`.

---

## 7. Questions

Audience is hierarchical: **guest ⊂ teacher**. Each request declares `audience` (`guest` by default): a guest sees only guest Sources, and a teacher sees guest + teacher Sources. The declared audience may not exceed the consumer token's maximum (`GUEST_AUTH_TOKEN` → guest, `TEACHER_AUTH_TOKEN` → teacher); otherwise the API answers `403 AUDIENCE_NOT_ALLOWED` without asking the model. `LifecycleService` maps visible audiences to ACTIVE Version IDs using SQLite's current Source audience. Qdrant always filters retrieval by those IDs, without reindexing an audience edit.

```bash
curl http://localhost/api/v1/questions \
  -H "Authorization: Bearer $(grep '^GUEST_AUTH_TOKEN=' .env | cut -d= -f2)" \
  -H "Content-Type: application/json" \
  -d '{"question":"¿Cuál es el horario del curso de especialización en Ciberseguridad?","audience":"guest"}'
```

The system prompt receives the current `DD/MM/YYYY` in `Atlantic/Canary`, must explicitly flag expired deadlines without inventing new ones, and cannot emit URLs. Answers with a bare URL are rejected through one repair attempt.

Citations combine verified Qdrant chunk data with Source data in SQLite: `documentId`, `versionId`, `documentTitle`, required `section`, `sectionPath`, `academicYear`, `excerpt`, original `sourceUrl`, related `links`, and `checkedAt`. There is no page field and the model cannot invent those values.

```json
{
  "status": "found",
  "answer": "Entre las 8:00 y las 14:00.",
  "citations": [{
    "documentId": "uuid",
    "versionId": "uuid",
    "documentTitle": "Curso de Especialización en Ciberseguridad...",
    "section": "Estructura del Curso",
    "sectionPath": ["Estructura del Curso"],
    "academicYear": "2026-2027",
    "excerpt": "En el curso 26-27 se impartirá entre las 8:00 y las 14:00.",
    "sourceUrl": "https://sites.google.com/ieselrincon.es/ciberseguridad/inicio",
    "links": [],
    "checkedAt": "2026-11-29T10:00:00.000Z"
  }],
  "requestId": "uuid"
}
```

A question without supporting evidence returns `{ status: "not_found", answer: null, citations: [] }`.

---

## 8. Preview

Preview a READY or ACTIVE candidate without changing lifecycle state:

```bash
ADMIN_TOKEN=$(grep '^ADMIN_AUTH_TOKEN=' .env | cut -d= -f2)
curl -X POST http://localhost/api/v1/admin/versions/<versionId>/preview \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"question":"¿Cuál es el horario?","audience":"guest"}'
```

The candidate is always included, even if its Source is broader than the request audience. Other ACTIVE Versions are filtered through the same audience hierarchy as normal questions. Citations retain the same Source URL, links, and checked timestamp. An invalid target returns `VERSION_NOT_PREVIEWABLE`; queue behavior and `Retry-After` remain consistent with `/api/v1/questions`.

---

## 9. Archive

Archive immediately removes a Version from search membership while preserving its database history:

```bash
ADMIN_TOKEN=$(grep '^ADMIN_AUTH_TOKEN=' .env | cut -d= -f2)
curl -X POST http://localhost/api/v1/admin/versions/<versionId>/archive \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

The response contains `state: "ARCHIVED"`. Archiving is idempotent and schedules Qdrant cleanup once, so old vectors do not reappear even if cleanup retries later. Reactivation requires an approved candidate Version, not direct resurrection of an archived one.

---

## 10. Tests

```bash
# Local unit, contract and integration suites
npx vitest run tests/unit/
npx vitest run tests/contract/
npx vitest run tests/integration/
npx vitest run tests/e2e/

# All default tests (evaluations and Docker-only Qdrant excluded)
npm test

# Recorded real Sources: local HTML + deterministic fake Ollama + disposable Qdrant
npm run test:evaluations
```

Recorded evaluations bundle one shared corpus of all eight Sources and require Docker/Testcontainers, but never call public websites. Optional real content and real-model evaluation uses:

```bash
# Requires Docker and the configured real Ollama models
npm run eval:live
```

`eval:live` is optional and intentionally outside default CI: it uses real manifest URLs and reports content drift. It is not an offline test and is never a required default test.

---

## 11. Load test

Against a running, registered corpus:

```bash
npm run test:load
```

Autocannon sends 100 simultaneous connections for 30 seconds. The run checks connection errors, bounded queue backpressure (only 200/429), health, and memory behavior.

---

## 12. Diagnostics

Opt in through `.env`:

```ini
DIAGNOSTICS_ENABLED=true
```

```bash
tsx src/diagnostics/diagnostics.cli.ts list --limit 50
tsx src/diagnostics/diagnostics.cli.ts purge
```

Diagnostics expire after 24 hours by default. They are only available through authenticated CLI inspection, not as an external diagnostic backend.

---

## 13. Annual replacement

Each academic year:

1. Edit Source metadata (`academicYear`, audience, or requiresReview) with `PATCH /api/v1/admin/sources/:sourceId`. Audience-only changes affect visibility immediately without reindexing; metadata-only edits never reset omitted `requiresReview`.
2. Use **Check Source Now** or wait for the hourly Comprobación. The normalized content hash decides whether to create a new INDEXING Version rather than making a Version merely because the calendar year changed.
3. Compare the candidate with ACTIVE in **Diff Candidate**. Auto-activation applies the same section, shrinkage, academic-year, and review guards. If a warning blocks activation, approve manually only after review.

To refresh recorded institutional HTML for development fixtures, verify the manifest, then run:

```bash
npm run fixtures:record
npm run test:evaluations
```

Backups retain environment configuration and source history, not just vectors; after restoring them, Comprobaciones retrieve current institutional Source content normally.

---

## 14. Ubuntu backup/restore

See [docs/operations/backup-restore.md](docs/operations/backup-restore.md) for online SQLite backup, Qdrant snapshots, environment backup, automated cron backups, point-in-time restore, and disaster recovery. Register restored Sources or run existing Comprobaciones afterwards to validate content and, if required, accumulate new Versions. See [docs/operations/ubuntu-server.md](docs/operations/ubuntu-server.md) for deployment and update procedures. For the IsardVDI host with an NVIDIA GPU (`compose.gpu.yaml`, the API served under `/rag`), see [docs/operations/isardvdi-gpu.md](docs/operations/isardvdi-gpu.md).

---

## Architecture

```text
Caddy → API (Express + Sources + SectionChunker + workers)
         ├── SQLite (sources, Versions, jobs, warnings, citations)
         ├── Qdrant (section embeddings + canonical payloads)
         └── Ollama (chat + embeddings)

Scheduler hourly/trigger → SourceCheckService → IndexingWorker → activation
```

- **API:** Express, Zod, admin bearer separated from public bearer auth.
- **Sources:** current institutional URLs, normalized fetch/extraction, content hashes, check metadata, and audiences.
- **SQLite:** authoritative Version state, Source data, job metadata, cleanup and optional diagnostics.
- **Qdrant:** verified section-payload vectors; URLs are enriched later from SQLite at answer time.

---

## API overview

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health/live`, `/health/ready` | No | Liveness/readiness |
| `POST, GET` | `/api/v1/admin/sources` | Admin Bearer | Register and list Sources |
| `GET, PATCH, DELETE` | `/api/v1/admin/sources/:sourceId` | Admin Bearer | Read, edit, or archive/delete a Source |
| `POST` | `/api/v1/admin/sources/:sourceId/check` | Admin Bearer | Synchronous Comprobación |
| `GET` | `/api/v1/admin/sources/:sourceId/versions` | Admin Bearer | Version summaries and warnings |
| `GET` | `/api/v1/admin/versions/:versionId/chunks` | Admin Bearer | Ordered section chunks |
| `GET` | `/api/v1/admin/versions/:versionId/diff` | Admin Bearer | Candidate ↔ ACTIVE comparison |
| `POST` | `/api/v1/admin/versions/:versionId/activate` | Admin Bearer | Approve a READY Version |
| `POST` | `/api/v1/admin/versions/:versionId/archive` | Admin Bearer | Archive and clean up |
| `POST` | `/api/v1/admin/versions/:versionId/preview` | Admin Bearer | Question through a candidate |
| `POST` | `/api/v1/questions` | Public Bearer | Audience-filtered grounded response |
| `GET` | `/openapi.json`, `/docs` | None | Generated API documentation (public; the operations it lists still need their token) |

Legacy PDF uploads and document-based lifecycle routes have been removed.

---

## Project structure

```text
├── compose.yaml / compose.dev.yaml # Production and local stacks
├── Dockerfile / Caddyfile          # Runtime image and ingress
├── .env.example                    # Environment template
├── src/                            # Modules by glossary concept (see AGENTS.md)
│   ├── server.ts                   # Entry point: startup and graceful shutdown
│   ├── composition/                # Wires concrete implementations together
│   ├── access/                     # Audiencia and Tokens de consumidor
│   ├── sources/                    # Fuentes + Comprobaciones: fetch, extraction, scheduler
│   ├── documents/                  # Versiones: chunking, indexing/cleanup workers, activation, diff
│   ├── questions/                  # Grounded answers: prompt, citations
│   ├── api/                        # HTTP: routes/*.routes.ts, schemas/ (Zod + OpenAPI)
│   ├── infra/                      # Adapters: persistence (SQLite + migrations), vector-store (Qdrant), models (Ollama)
│   └── health/ diagnostics/ config/ shared/
├── scripts/
│   ├── record-fixtures.ts          # Refresh real institutional HTML
│   └── wait-for-models.ts
├── fixtures/
│   ├── sources/                    # manifest.json + eight real HTML pages
│   └── evaluations/                # Real-source evaluation questions
├── tests/                          # Unit, integration, contract, E2E, evaluation
├── bruno/Admin/{Sources,Versions,Seed}
└── docs/
    ├── operations/                # Deployment and backup/restore
    ├── adr/                       # Architecture decision records
    └── superpowers/               # Historical and current design specifications
```

---

Each folder of `src/` is named after a concept of `CONTEXT.md` (e.g. `src/sources/` for Fuentes and Comprobaciones) and owns its repositories, workers and policies; `tests/contract/architecture.test.ts` enforces the dependency rules described in `AGENTS.md` and `docs/adr/0003-modulos-por-concepto-del-glosario.md`.

## License

ISC
