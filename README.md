# connectia-rag

Teacher-owned, Spanish-only RAG service for the Connectia course project. Sources are read directly from institutional Google Sites and Google Docs, kept up to date with scheduled Comprobaciones, indexed by section in Qdrant, and cited with their original URL.

## Prerequisites

- Docker Engine 27.x and Docker Compose plugin v2.x
- Node.js 24.x (for development without Docker)
- Git
- Ubuntu Server 24.04 LTS or compatible Linux
- At least 8 GB RAM and 4 CPU cores (for `qwen3:8b`)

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

The initial `model-init` run downloads `qwen3:8b` and `qwen3-embedding:0.6b`. It may take several minutes; the API remains unready until models are healthy.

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

### Follow-up questions

The API keeps no conversation state. To ask a follow-up ("¿Y qué se aprende en ese curso?"), the client sends the earlier turns in `history`, oldest first. The latest `RAG_HISTORY_TURNS` turns (3 by default) go to a short rewrite step that turns the follow-up into a standalone question. That rewritten question is then searched and answered as usual. The history is only used to understand the question; the answering model never sees it and it is never cited.

```bash
curl http://localhost/api/v1/questions \
  -H "Authorization: Bearer $(grep '^GUEST_AUTH_TOKEN=' .env | cut -d= -f2)" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "¿Y qué se aprende en ese curso?",
    "history": [{
      "question": "¿Cuántas horas dura el curso de especialización en Ciberseguridad?",
      "answer": "El curso de especialización en Ciberseguridad dura 720 horas."
    }]
  }'
```

`history` accepts up to 10 turns of `{ question, answer }`, where `question` has 1–1000 characters and `answer` up to 4000 characters, or `null` when that turn had no answer. Anything else returns `400 QUESTION_HISTORY_INVALID`. The rewrite goes through the same generation queue and is recorded as a `rewrite` Phase in the Trace. It has its own deadline (`REWRITE_TIMEOUT_MS`, 20 s) and output cap (`REWRITE_MAX_TOKENS`, 1024 tokens including qwen3's reasoning), because the model can occasionally loop while reasoning. If the rewrite fails, times out or returns malformed output, the original question is answered instead; only a saturated or expired queue fails the request.

`npm run eval:follow-ups` measures the rewrite against `fixtures/evaluations/follow-ups.json`: each case lists what its standalone question must and must not say. Run it after changing the rewrite prompt or the chat model (`--repetitions N`, `--json`, `--gate` with `EVAL_FOLLOW_UP_MIN_PASS`, 0.9 by default). With diagnostics enabled, the rewritten question is stored next to the typed one in `searched_question`.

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

# Retrieval layer (capa R): recorded real vectors replayed against a disposable Qdrant
npm run test:evaluations
```

The evaluation has two layers with different guarantees (`docs/adr/0004-evaluacion-en-dos-capas-con-juez-sin-referencia.md`). The fake Ollama server is only used by unit and E2E tests to inject failures; it never takes part in the evaluation.

**Retrieval layer (capa R, in CI).** `npm run test:evaluations` loads `fixtures/evaluations/embeddings/` (a readable `manifest.json` plus `vectors.bin`, recorded once with `qwen3-embedding:0.6b`), inserts the chunks into a Testcontainers Qdrant and requires each `found` question of `fixtures/evaluations/questions.json` to rank its expected Source and section within the top 3 (topK 8, threshold 0). It needs Docker but never calls Ollama, so it is deterministic. Before searching, drift guards recompute the chunks from `fixtures/sources/` and fail naming the re-record command when the fixtures, the chunker, the questions or the manifest changed:

```bash
# Re-record the snapshot (needs Ollama with qwen3-embedding:0.6b)
npm run fixtures:record-eval-vectors
```

**Generation layer (capa G, outside CI).** It needs real models, takes minutes and is not deterministic, so it cannot block a pull request; it blocks the deploy instead. Each question runs 3 times with the context pinned to the recorded chunks (so only generation can fail) and passes with 2 of 3. Every repetition must state the question's `requiredFacts`, invent no number, cite only injected chunks and contain no URL (dictamen A), and a reference-free judge (`JUDGE_MODEL`, `phi4:14b` by default) that never sees an expected answer must give faithfulness and relevancy of at least 0.8 (dictamen B).

```bash
# Every model of the 2x2 matrix (EVAL_CHAT_MODELS); writes reports/evaluations/<date>-<HHMMSS>-<sha7>.{json,md}
npm run eval:matrix

# Release gate: only OLLAMA_CHAT_MODEL (production); exits 1 if any question is below 2/3
npm run eval:gate

# Per-question deltas between two reports; refuses (exit 2) if judge, prompts or reference set differ
npm run eval:compare -- reports/evaluations/<base>.json reports/evaluations/<head>.json

# Retrieval layer plus one question against the production model through the generation harness (no report)
npm run eval:live
```

The matrix needs `gemma3:4b`, `gemma3:12b`, `qwen3:8b`, `qwen3:14b` and `phi4:14b` pulled in Ollama; it stops before generating anything if one is missing. Only the production model can block a deploy; the other models are a comparison.

**Fixtures against production.** `npm run eval:audit` re-fetches every fixture Source from its real URL and reports which ones changed or disappeared, and with `ADMIN_BASE_URL` and `ADMIN_AUTH_TOKEN` also which Sources production has that the fixtures lack (`--check` exits 1 on drift). When a Source is added or removed: update `fixtures/sources/manifest.json`, run `npm run fixtures:record` and `npm run fixtures:record-eval-vectors`, and review by hand the questions that touch it.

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

## How it works

connectia-rag answers questions about the school using only official pages. It has two halves that share SQLite, Qdrant and Ollama: **ingestion** keeps an indexed copy of every Source up to date, and **answering** turns a question into a grounded, cited answer.

```mermaid
flowchart LR
    client(["Consumer<br/>course backend"]) -- "POST /api/v1/questions" --> caddy
    admin(["Admin<br/>Bruno"]) -- "/api/v1/admin/*" --> caddy
    caddy["Caddy<br/>TLS + /rag prefix"] --> api["API (Express)<br/>+ scheduler<br/>+ indexing and cleanup workers"]
    api --> sqlite[("SQLite<br/>Sources, Versions, jobs,<br/>Traces, diagnostics")]
    api --> qdrant[("Qdrant<br/>section vectors + payloads")]
    api --> ollama[["Ollama<br/>qwen3-embedding:0.6b<br/>qwen3:8b"]]
    api -- "hourly check" --> sites(["Google Sites / Docs"])
```

### Ingestion

```mermaid
flowchart TD
    A["Scheduler: every hour,<br/>or POST /sources/:id/check"] --> B["SafeFetcher downloads the Source<br/>allow-listed hosts · no private IPs · timeout · size limit"]
    B --> C["Extractor: HTML → headings,<br/>paragraphs, list items, links"]
    C --> D{"Content hash equal<br/>to the latest Version?"}
    D -- yes --> E["unchanged<br/>nothing is re-indexed"]
    D -- no --> F["Candidate Version + indexing job<br/>(SQLite)"]
    F --> G["SectionChunker: one chunk per section<br/>merge &lt; 150 chars · split &gt; 1,500"]
    G --> H["Embed chunks in batches<br/>qwen3-embedding:0.6b · 1,024 dims"]
    H --> I["Upsert points into Qdrant<br/>vector + text, section, Version, links"]
    I --> J{"Activation guards:<br/>review required? no sections?<br/>text shrank &gt; 50 %? other academic year?"}
    J -- "no warnings" --> K["ACTIVE<br/>previous Version archived<br/>and removed from Qdrant"]
    J -- "warnings" --> L["READY<br/>admin reviews /diff and /preview,<br/>then /activate"]
```

1. **Source.** An admin registers the URL of an institutional Google Sites page or Google Doc, with its academic year and audience (`guest` or `teacher`). The Source stores only the address and that metadata, not the content.
2. **Comprobación (check).** Every hour, or on demand with `POST /admin/sources/:id/check`, the scheduler downloads each Source through `SafeFetcher`. It follows redirects by hand, re-checking each hop against `SOURCE_ALLOWED_HOSTS`, rejects private IPs, and stops at the timeout or size limit. A transient failure (timeout, 5xx) is ignored; a persistent one counts, and after `SOURCE_FAILURE_ARCHIVE_THRESHOLD` failures in a row the Source's Versions are archived.
3. **Extraction and hash.** The extractor turns the HTML into ordered blocks (headings, paragraphs, list items) with absolute links. A hash of that content is compared with the latest Version: if it is the same, the check ends as `unchanged` and nothing is re-indexed. This is what makes an hourly check cheap.
4. **Chunking.** When the content changed, a candidate Version is created and an indexing job is queued. The worker splits the document **by section**: each heading starts a chunk, sections shorter than 150 characters are merged and sections longer than 1,500 are split. Each chunk keeps its section path and links, and is embedded with the document title and section in front, so a chunk always means something on its own.
5. **Embedding and storage.** Chunks are embedded in batches with `qwen3-embedding:0.6b` (1,024 dimensions) and stored in Qdrant with their payload (text, section, Version, links). If embedding keeps failing, the Version ends `FAILED` and the current ACTIVE one keeps answering.
6. **Activation.** The activation guards look for warnings: the Source requires manual review, no sections were found, the text shrank by more than half, or the page seems to belong to another academic year. With no warnings, the Version becomes `ACTIVE` and the previous one is archived and cleaned out of Qdrant. With warnings, it stays `READY` until an admin compares it (`/diff`), tries it (`/preview`) and activates it. Activating only changes state in SQLite, so the switch is instant.

### Answering a question

```mermaid
sequenceDiagram
    autonumber
    participant C as Consumer
    participant A as API
    participant S as SQLite
    participant O as Ollama
    participant Q as Qdrant
    C->>A: POST /api/v1/questions<br/>{question, audience, history?} + Bearer token
    A->>A: token allows this audience? (else 403)
    A->>S: ACTIVE Versions visible to the audience
    S-->>A: allowed Version IDs
    opt history sent
        A->>O: rewrite the follow-up (qwen3:8b, through the gate)
        O-->>A: standalone question (or keep the original)
    end
    A->>O: embed the question
    O-->>A: vector
    A->>Q: search top 6, score ≥ 0.35, only allowed Versions
    Q-->>A: chunks
    alt no chunk is similar enough
        A-->>C: 200 not_found (no LLM call)
    else chunks found
        A->>O: grounding prompt + chunks (qwen3:8b, through the gate)
        O-->>A: {status, answer, citedChunkIds}
        A->>A: validate (cited IDs retrieved, no URLs), retry once
        A->>S: Source URL and checkedAt for the citations
        A->>S: Trace (and diagnostics if enabled)
        A-->>C: 200 {status, answer, citations, requestId}
    end
```

1. **Who is asking.** The request carries a consumer token and an `audience`. The token sets the maximum audience (ADR 0002): asking as `teacher` with the guest token returns `403 AUDIENCE_NOT_ALLOWED`. Audiences are hierarchical (`guest ⊂ teacher`), and SQLite turns the audience into the exact list of ACTIVE Version IDs the question may use. That list is the only access control Qdrant needs.
2. **Follow-ups.** The API keeps no conversation state. If the client sends earlier turns in `history`, the latest `RAG_HISTORY_TURNS` go to a short rewrite step that turns "¿y qué se aprende en ese curso?" into a question that stands on its own. If the rewrite fails or times out, the original question is used. The history never reaches the answering model (see [Follow-up questions](#follow-up-questions)).
3. **Retrieval.** The question is embedded with the same model as the chunks, and Qdrant returns at most `RAG_TOP_K` (6) chunks with a cosine score of at least `RAG_SCORE_THRESHOLD` (0.35), filtered to the allowed Versions. If nothing is similar enough, the answer is `not_found` without calling the LLM. This threshold is the first guard against made-up answers.
4. **Generation.** Model calls go through a generation gate that limits concurrent generations and the queue (`MAX_ACTIVE_GENERATIONS`, `MAX_QUEUED_GENERATIONS`, `QUESTION_QUEUE_TIMEOUT_MS`); a full queue returns `429` with `Retry-After`. `qwen3:8b` receives the grounding prompt (Spanish only, today's date in Atlantic/Canary, context treated as untrusted data, no URLs) and the retrieved chunks as JSON, and returns a decision: `found` with an answer and the IDs of the chunks it cites, or `not_found` / `ambiguous`.
5. **Validation and citations.** The decision is validated with Zod: every cited chunk must be one that was retrieved and the answer may not contain URLs. An invalid decision is retried once; a second failure returns `502 MODEL_OUTPUT_INVALID`. The model only chooses *which* chunks to cite: title, section, excerpt, links, Source URL and `checkedAt` are filled in by the server from Qdrant and SQLite, so they cannot be invented.
6. **Observability.** Every question leaves a text-free Trace (prompt version, outcome, time and tokens per phase: rewrite, embed, retrieve, generate). With `DIAGNOSTICS_ENABLED`, question and answer texts are also kept for `DIAGNOSTICS_TTL_HOURS`.

### Components

- **Caddy:** TLS and reverse proxy; serves the API under an optional path prefix (`/rag` in production).
- **API:** Express and Zod. Admin and consumer bearer tokens are separate. The same process runs the scheduler and the indexing and cleanup workers.
- **SQLite:** the source of truth for Sources, Version states, jobs, warnings, Traces and optional diagnostics.
- **Qdrant:** section vectors with their payloads. It holds no state about which Version is active; Source URLs are added from SQLite at answer time.
- **Ollama:** `qwen3-embedding:0.6b` for embeddings and `qwen3:8b` for answers and follow-up rewrites ([ADR 0005](docs/adr/0005-qwen3-8b-como-modelo-de-produccion.md)).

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
│   ├── record-evaluation-vectors.ts # Record the retrieval-layer embedding snapshot
│   ├── eval-matrix.ts / eval-compare.ts / eval-audit.ts # Generation layer, reports, drift
│   ├── evaluation/                 # Snapshot, checks, judge, harness, reports
│   ├── deploy.sh                   # build -> up -d on the GPU host (gate disabled for now)
│   └── wait-for-models.ts
├── fixtures/
│   ├── sources/                    # manifest.json + eight real HTML pages
│   └── evaluations/                # Reference set (questions.json) + embeddings/ snapshot
├── reports/evaluations/            # Committed generation reports (JSON + generated markdown)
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
