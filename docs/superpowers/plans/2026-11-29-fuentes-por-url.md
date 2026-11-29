# Fuentes por URL — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sustituir la subida de PDF por Fuentes por URL (Google Sites y Google Docs) que el RAG comprueba cada hora, trocea por secciones, activa con comprobaciones de seguridad y filtra por Audiencia; todo gestionado con una API de administración desde Bruno.

**Architecture:** Nuevo módulo `src/sources/` (registro de Fuentes, descarga segura, extractores, Comprobación, planificador, política de activación). La Comprobación descarga y extrae; si cambia el hash del texto normalizado crea una Versión `INDEXING` y encola un trabajo con el documento extraído en JSON. El `IndexingWorker` existente trocea por secciones, genera embeddings, guarda en Qdrant y aplica la política de activación. Audiencia, URL de origen y `checkedAt` se leen de SQLite al responder; el payload de Qdrant solo lleva lo que depende del contenido.

**Tech Stack:** Node ≥ 24, TypeScript (ESM, imports `.js`), Express 5, zod 4, better-sqlite3, Qdrant, Ollama vía LangChain, Vitest, Biome. Nueva dependencia: `cheerio` (parseo HTML).

**Spec:** `docs/adr/0001-fuentes-por-url-en-lugar-de-subida-de-pdf.md` + glosario `CONTEXT.md` + sección «Decisiones» de abajo (resultado de la sesión de grilling del 2026-11-29). El spec original `docs/superpowers/specs/2026-08-15-connectia-rag-demo-design.md` sigue vigente salvo donde lo contradicen estos documentos.

## Decisiones (spec de este plan)

1. Solo Fuentes por URL; se elimina todo lo relacionado con PDF (subida multipart, extractor, dependencias, errores `PDF_*`, Bruno `Indexing`).
2. Tipos de Fuente: `google_sites` y `google_doc`, tras la interfaz `SourceExtractor`. Docs se leen con `…/export?format=html`; el tipo se deduce de la URL; cualquier otra URL se rechaza al darla de alta.
3. 1 Fuente = 1 Documento; no se siguen enlaces.
4. Dominios permitidos configurables (defecto `sites.google.com,docs.google.com,*.googleusercontent.com`); solo `https`; IPs privadas/loopback rechazadas tras DNS; cada redirección validada; máx. 3 redirecciones; tamaño y tiempo limitados.
5. Comprobación cada hora + «Actualizar ahora». Nueva Versión solo si cambia el hash del texto extraído y normalizado.
6. Activación automática si: hay ≥ 1 sección, el texto no encoge > 50 % respecto a la Versión activa y el Curso académico detectado coincide con el configurado (o no se detecta). Si no, la Versión candidata queda `READY` con avisos. «Requiere revisión» por Fuente impide toda activación automática. (Respuesta HTTP 200 sin login se exige antes de crear Versión.)
7. 5xx/timeout: se mantiene la Versión activa. 404/410/login durante 24 Comprobaciones seguidas: se archiva la Versión activa y la Fuente pasa a `error`.
8. Chunk = sección; secciones > 1500 caracteres se dividen por bloque (párrafo/elemento de lista) con solapamiento de un bloque; secciones < 150 se unen a la siguiente hermana (o a la anterior si es la última). Embedding con prefijo `Título › Sección padre › Sección`.
9. Imágenes: se indexa `alt`; las secciones con imágenes y < 150 caracteres de texto generan aviso `IMAGE_ONLY_SECTION`. Sin OCR ni visión.
10. Citas desde payload/SQLite: añaden `sourceUrl`, `links`, `checkedAt`, `sectionPath`; `section` obligatoria; se elimina `page`. El modelo no puede escribir URLs.
11. La fecha de hoy (zona `Atlantic/Canary`) va en el prompt, con instrucción de señalar plazos ya pasados sin inventar nuevos.
12. Audiencia `externo ⊂ alumno ⊂ profesor`, configurada por Fuente, declarada por quien pregunta (defecto `externo`), aplicada como filtro de `versionId` en Qdrant.
13. API de administración en este servicio con `ADMIN_AUTH_TOKEN` propio (si falta, la API no existe); sin interfaz; visor de chunks de solo lectura con comparación candidata ↔ activa.
14. Fuentes gestionadas a mano desde Bruno.
15. Tests con copias grabadas de las 8 URLs reales (`fixtures:record`) + `eval:live` opcional; `questions.json` se reescribe sobre el contenido real.

## Global Constraints

- Tipos, interfaces y arrays `as const` en `<módulo>.types.ts`; nada de `interface`/`type` en ficheros de implementación; `import type` al importarlos (CLAUDE.md).
- Toda clase lleva TSDoc `/** … */` con su responsabilidad (CLAUDE.md).
- Agrupación por dominio: el nuevo código va en `src/sources/`; no crear `src/services/` (CLAUDE.md).
- Mensajes de error al cliente en español, con el sobre `{ error: { code, message, requestId, details? } }` vía `AppError`.
- Valores de Audiencia exactos: `externo`, `alumno`, `profesor`. Curso académico: `AAAA-AAAA` con años consecutivos.
- Umbrales exactos: 1500 / 150 caracteres; 50 % de encogimiento; 24 fallos persistentes; 3 redirecciones; intervalo 3 600 000 ms.
- `npm run typecheck`, `npm run lint` y `npm test` en verde al final de cada tarea.
- Commits con Conventional Commits; el que elimina contrato público lleva `!`.

## Review Focus

1. **Google redirige a una pantalla de consentimiento o de login** (`consent.google.com`, `accounts.google.com`) con 200: debe clasificarse como fallo persistente `login`, nunca indexarse. → test en Task 6.
2. **El HTML cambia en cada petición pero el texto no** (tokens, scripts, ids generados de Sites): no debe crear Versión nueva. → test en Task 3 (hash estable sobre dos copias con ruido distinto).
3. **Comprobación programada y «Actualizar ahora» a la vez sobre la misma Fuente**: una sola Versión nueva. → test en Task 8.
4. **URL de Docs pegada con `?tab=…#heading=…`** (la URL real del listado) o la misma Fuente registrada dos veces con formas distintas: se normaliza y la segunda devuelve 409. → tests en Tasks 3 y 11.
5. **URL desnuda dentro del texto** (la página de Python tiene una en «Estructura»): no debe llegar al modelo ni a la respuesta. → tests en Task 4 (se convierte en Enlace relacionado) y Task 10 (una respuesta con `http` dispara la reparación).

---

## Estructura de ficheros

```
src/sources/
  sources.types.ts          Source, SourceKind, Audience, ExtractedDocument, FetchOutcome, CheckResult, VersionWarning…
  source-url.ts             detectSourceKind(url), toFetchUrl(url)
  google-sites.extractor.ts GoogleSitesExtractor
  google-doc.extractor.ts   GoogleDocExtractor
  extractors.ts             extractorFor(kind)
  content-hash.ts           normalizedDocumentText(doc), contentHashOf(doc)
  academic-year.ts          detectAcademicYear(text)
  activation-policy.ts      evaluateActivation(input)
  safe-fetcher.ts           SafeFetcher
  source-check.service.ts   SourceCheckService (Comprobación)
  source-scheduler.ts       SourceScheduler (cada hora + trigger)
  audience.ts               visibleAudiences(audience)
src/documents/section-chunker.ts   SectionChunker (sustituye a text-chunker.ts)
src/persistence/migrations/002_sources.sql
src/persistence/repositories/source.repository.ts
src/api/routes/admin.ts           router /api/v1/admin
src/api/middleware/authenticate-admin.ts
scripts/record-fixtures.ts
fixtures/sources/*.html + fixtures/sources/manifest.json
tests/support/fixture-source-server.ts
bruno/Admin/**
```

Eliminados al final: `src/documents/pdf-extractor.ts`, `text-chunker.ts`, `upload-storage.ts`, `src/api/routes/indexing.ts`, `src/api/routes/documents.ts`, `scripts/generate-fixtures.ts`, `scripts/seed-corpus.ts`, `fixtures/pdfs/`, `fixtures/corpus.manifest.json`, `bruno/Indexing`, `bruno/Documents`, tests asociados.

---

### Task 1: Grabar las Fuentes reales como fixtures

**Files:**
- Create: `scripts/record-fixtures.ts`, `fixtures/sources/manifest.json`, `fixtures/sources/<key>.html` (8), `tests/support/fixture-source-server.ts`
- Modify: `package.json` (script `fixtures:record`), `src/sources/sources.types.ts` (crear con `Audience`, `audiences`, `SourceKind`, `sourceKinds`, `FixtureSource`)
- Test: `tests/unit/fixture-sources.test.ts`

**Interfaces:**
- Produces: `fixtures/sources/manifest.json` con `{ key, url, kind, title, academicYear: "2026-2027", audience }[]`; claves: `matricula-ciclos`, `matricula-eso-bachillerato`, `matricula-ib`, `curso-videojuegos`, `curso-python`, `curso-ciberseguridad`, `curso-ia-big-data`, `convalidaciones`. Audiencias: las 7 primeras `externo`, `convalidaciones` `alumno`.
- Produces: `startFixtureSourceServer(): Promise<{ baseUrl: string; urlFor(key: string): string; close(): Promise<void> }>` que sirve cada `<key>.html` en `http://127.0.0.1:<puerto>/<key>`.

- [ ] **Step 1: Test** `fixture-sources.test.ts`: `manifest has the 8 real sources` (8 entradas, claves exactas de arriba, cada `<key>.html` existe y pesa > 1 KB); `convalidaciones is a google_doc for alumno`; `fixture server serves each key with text/html`.
- [ ] **Step 2:** `npx vitest run tests/unit/fixture-sources.test.ts` → FAIL (no existe el manifiesto).
- [ ] **Step 3:** `scripts/record-fixtures.ts`: lee el manifiesto, descarga cada URL (Docs por su URL de exportación HTML, siguiendo la redirección a `googleusercontent.com`) y guarda el HTML crudo. En `matricula-ciclos` sustituye el número de cuenta bancaria por `ES00 0000 0000 0000 0000 0000`. Escribir el manifiesto a mano con las 8 URLs del listado. Ejecutar `npm run fixtures:record`.
- [ ] **Step 4:** Test → PASS.
- [ ] **Step 5:** `git commit -m "test: record real IES El Rincón sources as fixtures"`

### Task 2: Extractores de Google Sites y Google Docs

**Files:**
- Create: `src/sources/google-sites.extractor.ts`, `src/sources/google-doc.extractor.ts`, `src/sources/extractors.ts`
- Modify: `src/sources/sources.types.ts`, `package.json` (`cheerio`)
- Test: `tests/unit/source-extractors.test.ts`

**Interfaces:**
- Produces (tipos):
  ```ts
  interface ExtractedLink { text: string; url: string }
  interface ExtractedBlock {
    kind: "heading" | "paragraph" | "list_item" | "image";
    level: number | null;      // 1–6 solo en heading
    text: string;              // en image: alt o ""
    links: ExtractedLink[];    // URLs absolutas
  }
  interface ExtractedDocument { title: string; blocks: ExtractedBlock[] }
  interface SourceExtractor { readonly kind: SourceKind; extract(html: string, pageUrl: URL): ExtractedDocument }
  ```
- Produces: `extractorFor(kind: SourceKind): SourceExtractor`.

- [ ] **Step 1: Tests** sobre las fixtures de Task 1:
  - `sites: keeps only main content` — ningún bloque contiene `Report abuse`, `Page details`, `Got it`, `Embedded Files`, ni texto del aviso de cookies.
  - `sites: headings are heading blocks` — en `matricula-ciclos` existen headings con texto `¿A quién va dirigido?` y `Paso 1` … `Paso 4`.
  - `sites: links keep their href` — algún bloque de `matricula-ciclos` tiene un link con `url` que empieza por `https://forms.gle/`.
  - `sites: images become image blocks` — `curso-videojuegos` tiene ≥ 2 bloques `image` tras el heading `Fechas importantes`.
  - `doc: numbered section titles become headings` — `convalidaciones` tiene headings que empiezan por `1. Convalidaciones con estudios universitarios`, `2. Convalidación con Certificados de Profesionalidad`, `3. Convalidaciones entre módulos de FP`.
  - `doc: link text and following heading are separate blocks` — ningún bloque contiene `26-27.pdfDocumentación`.
  - `doc: drops the repeated footer` — ningún bloque contiene `www.ieselrincon.org` salvo como link.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implementar ambos extractores con `cheerio`. Sites: seleccionar el contenedor de contenido principal (`[role="main"]`, confirmar en la fixture) y recorrer en orden de documento `h1–h6`, `p`, `li`, `img`. Docs: el HTML exportado marca títulos con `h1–h6` o con párrafos de estilo de título; en esta fixture los títulos de sección son párrafos que empiezan por `N. ` — tratarlos como `heading` nivel 1 solo cuando el párrafo entero está en negrita o tiene clase de título (ver la fixture). Pie: descartar el último bloque si coincide con el patrón de dirección/teléfonos/`www.`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(sources): add Google Sites and Google Docs extractors"`

### Task 3: URL de Fuente y hash de contenido

**Files:**
- Create: `src/sources/source-url.ts`, `src/sources/content-hash.ts`
- Test: `tests/unit/source-url.test.ts`, `tests/unit/content-hash.test.ts`

**Interfaces:**
- Produces: `detectSourceKind(url: URL): SourceKind | null`; `toFetchUrl(url: URL): URL`; `normalizedDocumentText(doc: ExtractedDocument): string` (bloques no-imagen unidos por `\n`, pasados por `normalizeExtractedText`, que se mueve a `src/sources/content-hash.ts` desde `pdf-extractor.ts`); `contentHashOf(doc: ExtractedDocument): string` (sha256 hex de lo anterior + `\n` + URLs de links ordenadas).

- [ ] **Step 1: Tests:**
  - `detects google_doc from edit url with tab and heading` — `https://docs.google.com/document/d/1525uY-ETdxrCrMxt_5yAB0y8CtMTaX-38VJpI6SY7Hs/edit?tab=t.0#heading=h.fu0zfusa5sr9` → `google_doc`; `toFetchUrl` → `https://docs.google.com/document/d/1525uY-ETdxrCrMxt_5yAB0y8CtMTaX-38VJpI6SY7Hs/export?format=html`.
  - `detects google_sites` for `https://sites.google.com/ieselrincon.es/ciberseguridad/inicio`; `toFetchUrl` quita query y fragmento.
  - `rejects other urls` — `https://www.todofp.es/x` y `http://sites.google.com/x` → `null`.
  - `hash is stable across volatile html` — extraer la fixture de `curso-python` y una copia con `<script>` y atributos `data-*` distintos inyectados → mismo `contentHashOf`.
  - `hash changes when a date changes` — cambiar `3 de julio` por `4 de julio` → hash distinto.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(sources): normalize source urls and hash extracted text"`

### Task 4: SectionChunker

**Files:**
- Create: `src/documents/section-chunker.ts`
- Modify: `src/documents/document.types.ts` (`SectionChunkInput`, `SectionChunkResult`, `Chunk`), `src/rag/rag.types.ts` (`ChunkPayload`), `src/sources/sources.types.ts` (`VersionWarning`)
- Test: `tests/unit/section-chunker.test.ts`

**Interfaces:**
- Produces:
  ```ts
  interface ChunkPayload {
    documentId: string; versionId: string; documentTitle: string; academicYear: string;
    sectionPath: string[]; section: string; chunkIndex: number; contentHash: string;
    text: string; links: ExtractedLink[];
  }
  interface Chunk extends ChunkPayload { pointId: string; embeddingText: string }
  interface SectionChunkInput { documentId: string; versionId: string; documentTitle: string; academicYear: string; contentHash: string; document: ExtractedDocument }
  interface VersionWarning { code: "IMAGE_ONLY_SECTION" | "NO_SECTIONS" | "TEXT_SHRANK" | "ACADEMIC_YEAR_MISMATCH" | "REVIEW_REQUIRED"; message: string; section: string | null }
  interface SectionChunkResult { chunks: Chunk[]; sectionCount: number; textLength: number; warnings: VersionWarning[] }
  class SectionChunker { split(input: SectionChunkInput): SectionChunkResult }
  ```
  `pointId = uuidv5(`${versionId}:${chunkIndex}`, CHUNK_POINT_NAMESPACE)` (se conserva la constante). `embeddingText = [documentTitle, ...sectionPath].join(" › ") + "\n\n" + text`.

- [ ] **Step 1: Tests:**
  - `one chunk per section` — doc con headings A, B (cada uno 400 caracteres) → 2 chunks, `section` `A` y `B`.
  - `nested headings build sectionPath` — h1 `Matrícula`, h2 `Paso 1` → `sectionPath` `["Matrícula","Paso 1"]`, `section` `Paso 1`.
  - `text before first heading uses document title as section`.
  - `long section splits only at block boundaries with one-block overlap` — sección de 10 `list_item` de 300 caracteres → ≥ 2 chunks, ninguno > 1500 salvo un bloque único mayor, ningún bloque cortado, el último bloque del chunk *n* es el primero del *n+1*.
  - `short section merges with next sibling` — `Paso 3` de 80 caracteres seguido de `Paso 4` → un chunk con ambos textos, `section` `Paso 3 · Paso 4`.
  - `short last section merges with previous`.
  - `links belong to the chunk whose text contains them`.
  - `bare urls in text become links` — párrafo `Más info: https://fpvideojuegos.ieselrincon.es` → `text` `Más info: [enlace]`, `links` contiene esa URL.
  - `image-only section warns` — heading `Fechas importantes` + 2 `image` sin alt → warning `IMAGE_ONLY_SECTION` con `section: "Fechas importantes"`; con `alt` `Calendario: 3 de julio` el alt aparece en `text`.
  - `no headings warns NO_SECTIONS` y `sectionCount` 0.
  - `real fixture smoke` — `curso-ciberseguridad` produce entre 3 y 20 chunks y todos tienen `section` no vacía.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implementar. Construir el árbol de secciones a partir de los `heading` por nivel; aplicar unión de cortas antes de dividir largas.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(documents): chunk extracted sources by section"`

### Task 5: Curso académico y política de activación

**Files:**
- Create: `src/sources/academic-year.ts`, `src/sources/activation-policy.ts`
- Modify: `src/sources/sources.types.ts` (`ActivationInput`, `ActivationDecision`)
- Test: `tests/unit/activation-policy.test.ts`

**Interfaces:**
- Produces: `detectAcademicYear(text: string): string | null` (reconoce `26-27`, `26/27`, `2026/2027`, `2026-2027`, solo pares consecutivos; devuelve el más frecuente normalizado a `AAAA-AAAA`; empate → el mayor).
- Produces:
  ```ts
  interface ActivationInput { requiresReview: boolean; sectionCount: number; textLength: number; activeTextLength: number | null; configuredAcademicYear: string; detectedAcademicYear: string | null }
  interface ActivationDecision { activate: boolean; warnings: VersionWarning[] }
  function evaluateActivation(input: ActivationInput): ActivationDecision
  ```

- [ ] **Step 1: Tests:** `detects 2026-2027 from mixed notations` (`curso 26-27`, `temporada 2026/2027` → `2026-2027`); `ignores non consecutive pairs` (`2026/2028` → null); `activates when all guards pass`; `blocks on zero sections` (NO_SECTIONS); `blocks when text shrinks more than 50%` (textLength 400, active 1000 → TEXT_SHRANK; 500 → activa); `blocks on academic year mismatch` (detected `2027-2028`, configured `2026-2027` → ACADEMIC_YEAR_MISMATCH, mensaje contiene ambos cursos); `undetected year does not block`; `requiresReview never activates` (REVIEW_REQUIRED); `first version has no shrink guard` (activeTextLength null).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar. **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(sources): add academic year detection and activation policy"`

### Task 6: SafeFetcher y configuración de descarga

**Files:**
- Create: `src/sources/safe-fetcher.ts`
- Modify: `src/config/env.ts`, `src/config/config.types.ts`, `src/sources/sources.types.ts` (`FetchOutcome`)
- Test: `tests/unit/safe-fetcher.test.ts`

**Interfaces:**
- Config nueva: `SOURCE_ALLOWED_HOSTS` (defecto `sites.google.com,docs.google.com,*.googleusercontent.com`, parseada a `string[]`), `SOURCE_FETCH_TIMEOUT_MS` (15 000), `SOURCE_MAX_BYTES` (5 MiB), `SOURCE_ALLOW_LOCAL_HTTP` (bool, defecto false; solo tests: permite `http://127.0.0.1`).
- Produces:
  ```ts
  type FetchOutcome =
    | { kind: "ok"; finalUrl: URL; html: string }
    | { kind: "transient"; reason: "server_error" | "timeout" | "network" }
    | { kind: "persistent"; reason: "not_found" | "gone" | "login" | "host_not_allowed" | "too_many_redirects" | "too_large" | "not_html" };
  class SafeFetcher { constructor(config: SafeFetcherConfig, lookup?: LookupFn); fetch(url: URL, signal?: AbortSignal): Promise<FetchOutcome> }
  ```
  Redirecciones con `redirect: "manual"`, máximo 3, cada `Location` validada (esquema, host permitido, DNS no privado).

- [ ] **Step 1: Tests** (servidor HTTP local + `lookup` inyectado): `ok returns html`; `500 is transient server_error`; `abort after timeout is transient timeout`; `404 is not_found`, `410 is gone`; `redirect to accounts.google.com is login`; `redirect to consent.google.com is login`; `redirect to other host is host_not_allowed`; `4 redirects is too_many_redirects`; `host resolving to 10.0.0.5 is host_not_allowed`; `http is rejected unless SOURCE_ALLOW_LOCAL_HTTP`; `body over SOURCE_MAX_BYTES is too_large`; `application/pdf is not_html`; `wildcard *.googleusercontent.com matches doc-10-4k-docstext.googleusercontent.com`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar con `fetch` nativo y `dns.promises.lookup({ all: true })`. **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(sources): add allowlisted fetcher with redirect and private network guards"`

### Task 7: Migración y repositorios

**Files:**
- Create: `src/persistence/migrations/002_sources.sql`, `src/persistence/repositories/source.repository.ts`
- Modify: `src/persistence/persistence.types.ts`, `src/persistence/repositories/document.repository.ts`, `src/persistence/repositories/indexing-job.repository.ts`, `src/documents/document.types.ts`, `src/documents/indexing.service.ts` (se elimina la clase `IndexingService`; queda `createIndexingComposition`), `src/api/app.ts`, `package.json` (quitar `multer`, `@types/multer`)
- Delete: `src/api/routes/indexing.ts`, `src/documents/upload-storage.ts`, `tests/unit/upload-storage.test.ts`, `tests/integration/indexing-create.test.ts`, `indexing-status.test.ts`, `indexing-cancellation.test.ts`, `indexing-late-cleanup.test.ts`, `bruno/Indexing/`
- Test: `tests/unit/persistence.test.ts` (ampliar), `tests/unit/source-repository.test.ts`

**Interfaces:**
- `002_sources.sql`:
  - Archiva todas las versiones no archivadas e inserta su `vector_cleanup_jobs` (si no existe).
  - `DROP TABLE indexing_jobs` y la recrea con: `id, document_id, version_id, source_id, extracted_json TEXT NOT NULL, status, stage, progress, attempts, lease_owner, lease_until, error_code, error_message, created_at, updated_at, completed_at` (sin `idempotency_key`, `request_hash`, `temp_file_path`).
  - `document_versions` añade `text_length INTEGER NOT NULL DEFAULT 0` y `warnings TEXT NOT NULL DEFAULT '[]'`.
  - `sources(id PK, document_id UNIQUE REFERENCES documents, url, fetch_url UNIQUE, kind CHECK IN ('google_sites','google_doc'), academic_year, audience CHECK IN ('externo','alumno','profesor'), requires_review INTEGER, status CHECK IN ('ok','failing','error'), consecutive_failures INTEGER, last_failure_reason TEXT, last_checked_at TEXT, last_success_at TEXT, created_at, updated_at)`.
- Produces `SourceRepository`: `create(input: NewSource): Source`, `find(id): Source | null`, `list(): Source[]`, `update(id, patch: SourcePatch): Source`, `delete(id): void`, `recordSuccess(id, at)`, `recordFailure(id, reason, at): Source` (incrementa contador; status `failing`), `markError(id)`, `citationContext(versionIds: readonly string[]): Map<string, { sourceUrl: string; checkedAt: string }>`, `activeVersionIdsForAudiences(audiences: readonly Audience[]): string[]`.
- `DocumentRepository` añade: `createIndexingVersion(input: { documentId; versionId; academicYear; contentHash; textLength })`, `latestComparableVersion(documentId): DocumentVersion | null` (ACTIVE, READY o INDEXING más reciente), `setWarnings(versionId, warnings: VersionWarning[])`, `listVersions(documentId)`, `archiveDocumentVersions(documentId)` (activa + candidatas, con cleanup).
- `IndexingJobRepository.enqueue` recibe `{ id, documentId, versionId, sourceId, extractedJson }`; se eliminan `findByIdempotencyKey` y `liveTempFilePaths`.

- [ ] **Step 1: Tests:** `migration archives legacy versions and schedules cleanup`; `fetch_url is unique` (segundo `create` con el mismo `fetch_url` → `PersistenceConflictError`); `recordFailure increments and recordSuccess resets`; `activeVersionIdsForAudiences filters by source audience` (fuentes externo/alumno/profesor activas; `["externo"]` → 1 id, `["externo","alumno","profesor"]` → 3); `citationContext returns url and last_success_at`; `audience change applies without reindex` (update audience → `activeVersionIdsForAudiences(["externo"])` cambia).
Añadir test `POST /api/v1/indexing/jobs returns 404`.

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar y borrar la subida multipart. `IndexingWorker` debe seguir compilando con el nuevo job (lee `extractedJson`); su lógica de chunking se cambia en Task 9 — hasta entonces sus tests de integración pueden marcarse `it.todo` con referencia a Task 9. **Step 4:** `npm run typecheck && npm test` → PASS.
- [ ] **Step 5:** `git commit -m "feat(persistence)!: add sources, source-based jobs and remove pdf upload"`

### Task 8: Comprobación (SourceCheckService)

**Files:**
- Create: `src/sources/source-check.service.ts`
- Modify: `src/sources/sources.types.ts` (`CheckResult`, `SourceCheckDependencies`), `src/config/env.ts` (`SOURCE_FAILURE_ARCHIVE_THRESHOLD`, defecto 24)
- Test: `tests/integration/source-check.test.ts`

**Interfaces:**
- Consumes: `SafeFetcher.fetch`, `extractorFor`, `contentHashOf`, `normalizedDocumentText`, `SourceRepository`, `DocumentRepository`, `IndexingJobRepository.enqueue`.
- Produces:
  ```ts
  type CheckResult = { sourceId: string; outcome: "unchanged" | "new_version" | "in_progress" | "transient_failure" | "persistent_failure" | "archived_after_failures"; versionId: string | null; reason: string | null };
  class SourceCheckService { check(sourceId: string, signal?: AbortSignal): Promise<CheckResult>; checkAll(signal?: AbortSignal): Promise<CheckResult[]> }
  ```
  Flujo: si hay Versión `INDEXING` del documento → `in_progress`. Descarga → si `transient` → `recordFailure` sin contar para archivar (no incrementa `consecutive_failures`) → `transient_failure`. Si `persistent` → `recordFailure`; al llegar al umbral → `archiveDocumentVersions` + `markError` → `archived_after_failures`. Si `ok` → extraer, hash; igual a `latestComparableVersion` → `recordSuccess`, `unchanged`. Distinto → en una transacción `createIndexingVersion` + `enqueue` con `extractedJson = JSON.stringify(doc)` → `new_version`. Un candado en memoria por `sourceId` serializa llamadas concurrentes.

- [ ] **Step 1: Tests** (fixture server + SQLite en memoria): `first check creates a version and job`; `second check with same content is unchanged`; `changed fixture creates a new version`; `concurrent check and manual check create one version` (dos `check` en paralelo → resultados `{new_version, in_progress|unchanged}`, 1 versión); `500 keeps active version and does not count toward archive`; `24 consecutive 404 archive the active version and mark source error` (con 23 sigue activa); `success after failures resets the counter`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar. **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(sources): check sources and enqueue new versions on change"`

### Task 9: Worker de indexación sobre documentos extraídos

**Files:**
- Modify: `src/workers/indexing.worker.ts`, `src/workers/workers.types.ts`, `src/documents/indexing.service.ts` (composición), `src/rag/qdrant-vector-store.ts` (payload)
- Delete: `src/documents/pdf-extractor.ts`, `src/documents/text-chunker.ts`, `tests/unit/pdf-processing.test.ts`, `tests/support/create-test-pdf.ts`
- Test: `tests/integration/indexing-worker.test.ts` (reescribir)

**Interfaces:**
- Consumes: `SectionChunker.split`, `evaluateActivation`, `detectAcademicYear`, `DocumentRepository.setWarnings/activate`, `SourceRepository.find`.
- Etapas: `chunking` 35, `embedding` 55, `storing` 85, `finalizing` 95, `completed` 100 (se elimina `extracting`). Embedding de `chunk.embeddingText`; payload = `ChunkPayload` de Task 4. Tras `READY`: `evaluateActivation` con `activeTextLength` de la Versión activa y `detectedAcademicYear` del texto normalizado; guardar `warnings` (los del chunker + los de la política); si `activate` → `documents.activate(documentId, versionId)`.

- [ ] **Step 1: Tests:** `indexes an extracted fixture and activates it` (estado `ACTIVE`, puntos en Qdrant con `sectionPath` y `links`, sin `page`); `embeds the prefixed text` (fake Ollama recibe `Ciberseguridad … › Fechas importantes\n\n…`); `requiresReview leaves version READY with REVIEW_REQUIRED`; `year mismatch leaves READY and keeps previous ACTIVE`; `image warnings are stored on the version`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar y borrar los ficheros PDF. **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** `git commit -m "feat(workers): index extracted sources by section and auto-activate"`

### Task 10: Respuestas — Audiencia, citas y prompt

**Files:**
- Create: `src/sources/audience.ts`
- Modify: `src/api/routes/questions.ts`, `src/documents/lifecycle.service.ts`, `src/documents/document.types.ts`, `src/rag/citation.service.ts`, `src/rag/rag.types.ts`, `src/rag/question.service.ts`, `src/rag/prompt.ts`, `src/api/openapi.ts`
- Test: `tests/unit/question-service.test.ts`, `tests/contract/canonical-api.test.ts`

**Interfaces:**
- `visibleAudiences(audience: Audience): Audience[]` — `externo` → `["externo"]`; `alumno` → `["externo","alumno"]`; `profesor` → las tres.
- `POST /api/v1/questions` body `{ question, audience? }` (`.strict()`; `audience` inválida → 400 `QUESTION_INVALID`; ausente → `externo`). `LifecycleReader.allowedActiveVersions(audience: Audience): string[]`.
- `Citation = { documentId; versionId; documentTitle; section: string; sectionPath: string[]; academicYear; excerpt; sourceUrl: string; links: ExtractedLink[]; checkedAt: string }` (sin `page`). `sourceUrl`/`checkedAt` vía `SourceRepository.citationContext`.
- Contexto al modelo: `{ chunkId, text, documentTitle, section }` (sin links ni URLs). `buildGroundingPrompt(today: string): string` sustituye a la constante; añade: fecha de hoy `DD/MM/AAAA` en `Atlantic/Canary` desde `Clock`, «si un plazo ya ha pasado, dilo explícitamente y no inventes plazos nuevos» y «no escribas URLs». Una respuesta `found` cuyo `answer` contiene `https?://` se trata como inválida y pasa por el intento de reparación existente.

- [ ] **Step 1: Tests:** `alumno does not retrieve profesor sources` (versionIds pasados a `search` excluyen la Fuente profesor); `missing audience defaults to externo`; `invalid audience is 400`; `citation carries sourceUrl, links and checkedAt and no page`; `prompt contains today in Atlantic/Canary` (reloj fijo `2026-11-29T23:30:00Z` → `29/11/2026`); `answer with url triggers repair`; contrato OpenAPI actualizado.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar. **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(rag)!: filter by audience and cite source urls instead of pages"`

### Task 11: API de administración — Fuentes y Comprobación

**Files:**
- Create: `src/api/routes/admin.ts`, `src/api/middleware/authenticate-admin.ts`
- Modify: `src/config/env.ts` (`ADMIN_AUTH_TOKEN: z.string().min(32).optional()`, distinto de `AUTH_TOKEN`), `src/api/app.ts`, `src/api/api.types.ts`, `src/api/openapi.ts`
- Test: `tests/integration/admin-sources.test.ts`

**Interfaces:**
- Consumes: dependencia `onSourceChanged(sourceId: string): void` en `AdminRouteDependencies` (en tests, un espía; Task 13 la conecta a `SourceScheduler.trigger`).
- Montado en `/api/v1/admin` solo si `ADMIN_AUTH_TOKEN` existe (si no → 404). `AUTH_DISABLED` no afecta a admin. `AUTH_TOKEN` en admin → 401.
- `POST /sources` `{ url, title, academicYear, audience, requiresReview? = false }` → 201 `Source` y llama a `onSourceChanged(id)`; URL no soportada → 400 `SOURCE_URL_UNSUPPORTED`; host no permitido → 400 `SOURCE_HOST_NOT_ALLOWED`; `fetch_url` duplicada → 409 `SOURCE_ALREADY_REGISTERED`.
- `GET /sources`, `GET /sources/:sourceId`, `PATCH /sources/:sourceId` (title, academicYear, audience, requiresReview, url → si cambia la URL se dispara Comprobación), `DELETE /sources/:sourceId` → archiva Versiones y 204.
- `POST /sources/:sourceId/check` → 200 `CheckResult` (síncrono: «Actualizar ahora»).

- [ ] **Step 1: Tests:** `admin api is absent without ADMIN_AUTH_TOKEN`; `public token is rejected on admin`; `AUTH_DISABLED does not open admin`; `creates a source from the docs edit url` (guarda `fetch_url` de exportación); `duplicate url forms return 409`; `todofp.es is rejected`; `patch audience is visible immediately to questions`; `delete archives active version`; `check now returns new_version then unchanged`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar. **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(api): add admin sources api with its own token"`

### Task 12: API de administración — revisión de Versiones y chunks

**Files:**
- Modify: `src/api/routes/admin.ts`, `src/rag/qdrant-vector-store.ts` y `src/rag/rag.types.ts` (`VectorStore.listVersion(versionId: string): Promise<ChunkPayload[]>` vía `scroll`, orden por `chunkIndex`; añadir `"scroll"` a `QdrantClientLike`), `src/api/openapi.ts`
- Delete: `src/api/routes/documents.ts` (activate/archive/preview pasan aquí)
- Test: `tests/integration/admin-review.test.ts`

**Interfaces:**
- `GET /sources/:sourceId/versions` → `{ versionId, state, academicYear, contentHash, textLength, warnings, createdAt }[]`.
- `GET /versions/:versionId/chunks` → `{ chunkIndex, section, sectionPath, characters, text, links }[]`.
- `GET /versions/:versionId/diff` → `{ againstVersionId: string | null, added: ChunkView[], removed: ChunkView[], changed: { before: ChunkView; after: ChunkView }[], unchangedCount: number }`, emparejando por `sectionPath.join(" › ")`.
- `POST /versions/:versionId/activate`, `POST /versions/:versionId/archive`, `POST /versions/:versionId/preview` `{ question, audience? }` (misma semántica que el preview actual).

- [ ] **Step 1: Tests:** `lists chunks in order with sizes`; `diff against active shows a changed section` (fixture con `3 de julio` → `4 de julio` → 1 `changed`, sección `Fechas importantes`); `diff of first version has againstVersionId null and all added`; `approving a READY version activates it`; `preview answers with the candidate`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar. **Step 4:** Run → PASS.
- [ ] **Step 5:** `git commit -m "feat(api)!: move version review and lifecycle to the admin api"`

### Task 13: Planificador horario y limpieza final de PDF

**Files:**
- Create: `src/sources/source-scheduler.ts`
- Modify: `src/server.ts` (arranca el planificador y pasa `onSourceChanged = scheduler.trigger` al router admin), `src/config/env.ts` (`SOURCE_CHECK_INTERVAL_MS`, defecto 3 600 000; se eliminan `MAX_PDF_BYTES` y `TEMP_DIR`), `package.json` (quitar `pdf-parse`, `pdf-lib`; quitar `@langchain/community` si ya no se usa)
- Delete: `bruno/Documents/`, cualquier resto de `sweepOrphans`/`TEMP_DIR` en `server.ts`
- Test: `tests/unit/source-scheduler.test.ts`, `tests/integration/server-lifecycle.test.ts` (ajustar)

**Interfaces:**
- `class SourceScheduler { constructor(deps: { checks: Pick<SourceCheckService,"check"|"checkAll">; intervalMs: number; clock: Clock }); start(signal: AbortSignal): Promise<void>; trigger(sourceId: string): void }` — al arrancar ejecuta `checkAll`, luego cada `intervalMs`; `trigger` encola una Comprobación sin esperar; el apagado respeta el mismo `abortGraceMs` que los otros bucles de `server.ts`.

- [ ] **Step 1: Tests:** `runs checkAll at start and every interval` (temporizadores falsos de Vitest); `trigger runs a single check`; `stops on abort`; `creating a source through admin triggers a check` (integración con `server.ts`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar e integrar en `server.ts`; quitar dependencias PDF. **Step 4:** `npm run typecheck && npm run lint && npm test` → PASS.
- [ ] **Step 5:** `git commit -m "feat(sources): check sources hourly and on demand"`

### Task 14: Evaluación sobre las Fuentes reales

**Files:**
- Modify: `tests/evaluations/spanish-rag.test.ts`, `fixtures/evaluations/questions.json`, `package.json` (`eval:live`)
- Delete: `fixtures/pdfs/`, `fixtures/sources/*.json` antiguos, `fixtures/corpus.manifest.json`, `scripts/generate-fixtures.ts`, `scripts/seed-corpus.ts`, `scripts/fixtures.types.ts`, `tests/unit/fixture-generation.test.ts`
- Test: el propio suite de evaluación

**Interfaces:**
- `questions.json`: `{ id, question, audience, expectedStatus, expectedSourceKeys: string[], expectedSections: string[] }` (sustituye `expectedDocumentIds`/`expectedPages`). Al menos: plazo de nuevo ingreso CFGS (`matricula-ciclos`, `2–9 julio 2026`), horario de Ciberseguridad (`8:00–14:00`), duración de IA y Big Data (`600 horas`), límite del 60 % ECTS en convalidaciones con `audience: "alumno"`, la misma con `audience: "externo"` → `not_found`, una pregunta sin respuesta en el corpus → `not_found`, y una pregunta de plazo con reloj fijo en `2026-11-29` cuya respuesta indica que ya pasó.
- La suite registra las 8 Fuentes contra `startFixtureSourceServer` con `SOURCE_ALLOW_LOCAL_HTTP=true` y pasa por Comprobación → worker → preguntas. `EVAL_LIVE=true` (`npm run eval:live`) usa las URLs reales del manifiesto.

- [ ] **Step 1:** Reescribir preguntas y suite. **Step 2:** `npm run test:evaluations` → FAIL antes de adaptar el arnés. **Step 3:** Adaptar el arnés y borrar el corpus ficticio. **Step 4:** `npm run test:evaluations` → PASS; `npm run eval:live` ejecutado una vez a mano y su resultado anotado en el PR.
- [ ] **Step 5:** `git commit -m "test: evaluate against recorded real sources"`

### Task 15: Bruno y documentación

**Files:**
- Create: `bruno/Admin/Sources/*.bru` (listar, crear, ver, modificar, borrar, actualizar ahora), `bruno/Admin/Versions/*.bru` (versiones, chunks, diff, activar, archivar, preview), `bruno/Admin/Seed/*.bru` (8 altas de las Fuentes reales, con su `title`, `academicYear` `2026-2027` y `audience`)
- Modify: `bruno/environments/*.bru` (`adminToken`), `bruno/Questions/*.bru` (campo `audience`), `bruno/README.md`, `README.md` (procedimientos numerados de indexación y pregunta), `docs/superpowers/specs/2026-08-15-connectia-rag-demo-design.md` (nota al inicio: secciones 5.1, 5.2, 8 y `page` sustituidas por ADR 0001), `compose.yaml`/`.env.example` (`ADMIN_AUTH_TOKEN`, `SOURCE_*`)
- Test: `tests/contract/documentation.test.ts`, `tests/contract/compose-config.test.ts` (ajustar a los nuevos procedimientos y variables)

- [ ] **Step 1:** Ajustar los tests de contrato de documentación y compose a los nuevos pasos numerados (Comprobación → extracción → chunking por sección → embeddings → Qdrant → política de activación) y variables. **Step 2:** Run → FAIL. **Step 3:** Escribir Bruno, README, nota del spec y variables. **Step 4:** `npm test` → PASS; ejecutar la carpeta `Admin/Seed` contra `compose:dev` y comprobar con `GET /sources` que las 8 están `ok`.
- [ ] **Step 5:** `git commit -m "docs: document source-based ingestion and add admin Bruno collection"`
