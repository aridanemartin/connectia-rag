# Evaluación en dos capas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sustituir la suite de evaluación con Ollama falso por tres capas con garantías distintas: recuperación medida con una instantánea de vectores reales grabada (determinista, en CI), generación medida con modelos reales (tres repeticiones, hechos requeridos y juez sin referencia), y una matriz de cuatro modelos que se puede comparar entre ejecuciones. El despliegue se bloquea solo si empeora el modelo de producción.

**Architecture:** Dos mundos separados. La capa R (`tests/evaluations/retrieval.test.ts`) carga `fixtures/evaluations/embeddings/` (manifiesto + `vectors.bin`), los inserta en un Qdrant desechable y comprueba el ranking de cada pregunta, sin Ollama. La capa G (`scripts/eval-matrix.ts`) no toca Qdrant: instancia `QuestionService` con un `vectorStore.search` que devuelve los chunks grabados, de modo que el modelo real solo puede fallar en la generación; después aplica guardas deterministas y un juez local (`phi4:14b`) que nunca ve la respuesta esperada. Los informes se escriben en `reports/evaluations/` y `eval:compare` se niega a comparar ejecuciones con distinto juez, prompt, embedding o conjunto de referencia. El deploy ejecuta `eval:gate` contra el modelo de producción entre `docker compose build` y `up -d`.

**Tech Stack:** Node ≥ 24, TypeScript ESM (imports `.js`), Vitest, Qdrant (`@qdrant/js-client-rest`), Ollama (`@langchain/ollama`), zod, Biome. Sin dependencias nuevas.

**Spec:** `docs/adr/0004-evaluacion-en-dos-capas-con-juez-sin-referencia.md` + glosario `CONTEXT.md` + la sección «Decisiones» de abajo (resultado de la sesión de grilling del 2026-12-12).

## Decisiones (spec de este plan)

1. **Capa R:** el corpus se indexa una vez con el modelo de embeddings real y sus vectores se commitean. El test reproduce la búsqueda contra Qdrant sin llamar a Ollama. Determinista y semántica.
2. **Guardas de deriva en CI:** (a) hash del `embeddingText` de cada chunk recalculado desde las fixtures; (b) manifiesto de fixtures ↔ manifiesto de la instantánea; (c) todo `expectedSourceKeys` de `questions.json` existe en la instantánea. Las tres fallan nombrando `npm run fixtures:record-eval-vectors`.
3. **Capa G:** modelo real, 3 repeticiones por pregunta, y una pregunta pasa si **2 de 3** repeticiones pasan.
4. **Dictamen A (obligatorio):** cada repetición debe contener todos los `requiredFacts`, no puede inventar cifras (toda cifra de la respuesta aparece en el contexto inyectado), solo puede citar chunks inyectados y no puede contener URLs.
5. **Dictamen B (obligatorio):** un juez sin referencia puntúa `faithfulness` y `answerRelevancy` con la pregunta, el contexto y la respuesta; umbral 0.8 en ambas. Las preguntas `not_found` no pasan por el juez.
6. **Juez:** `phi4:14b` por defecto (`JUDGE_MODEL`), temperatura 0, `JUDGE_PROMPT_VERSION` propio, pasada separada de la generación, siempre distinto del modelo evaluado.
7. **Embedding:** `qwen3-embedding:0.6b` fijo para toda la matriz.
8. **Matriz:** 2×2 con `gemma3:4b`, `gemma3:12b`, `qwen3:8b`, `qwen3:14b`. `gemma3:12b` es producción.
9. **Gate de release:** solo se aborta el deploy si el modelo de producción no alcanza 2 de 3 en alguna pregunta. Los otros modelos son comparativa.
10. **Informes:** un JSON por ejecución con los cuatro modelos y un markdown generado; `eval:compare` con guardarraíl de identidad.
11. **Modelo falso:** sale de la evaluación; se queda como inyector de fallos en unit y e2e.
12. **Alta/baja de Fuentes:** actualizar manifiesto de fixtures, re-grabar HTML y vectores, y revisar a mano las preguntas afectadas. `npm run eval:audit` detecta deriva contra producción.

## Global Constraints

- Tipos, interfaces y arrays `as const` en ficheros `.types.ts`; `import type` al importarlos. Los ficheros de implementación no declaran `interface` ni `type` (CLAUDE.md).
- Toda clase lleva TSDoc `/** … */` con su responsabilidad (CLAUDE.md).
- Nada de `interface`/`type` en ficheros de implementación de `src/`; para `scripts/` y `tests/` rige la misma convención con `scripts/evaluation/evaluation.types.ts`.
- Mensajes de error al cliente en español. Los scripts pueden hablar inglés en su salida, pero el informe y los mensajes de fallo de los tests van en español.
- Valores exactos: `topK = 8`, `scoreThreshold = 0` en la capa R (se mide ranking, no filtrado), `repetitions = 3`, `passesRequired = 2`, umbral de juez `0.8`.
- El binario de vectores es `Float32LE`. El manifiesto es la fuente de verdad legible; `vectors.bin` solo lleva números.
- No commitear secretos. `JUDGE_MODEL`, `EVAL_CHAT_MODELS`, `EVAL_GIT_SHA` son configuración, no secretos.
- `npm run typecheck`, `npm run lint`, `npm test` y `npm run test:evaluations` en verde al final de cada tarea.
- Commits con Conventional Commits.

## Review Focus

1. **La instantánea queda desfasada** al editar una fixture o el chunker: el guard debe fallar con el comando de re-grabado, no dar un verde falso. → Task 2.
2. **Los `pointId` y `versionId` sintéticos** deben ser reproducibles y los `allowedVersionIds` del test deben coincidir con los `payload.versionId` insertados, o Qdrant devuelve cero resultados. → Tasks 1 y 2.
3. **El juez no ve la respuesta esperada** y corre en pasada separada; si comparte pasada con la generación, contamina latencias. → Task 5.
4. **La guarda de cifras** no debe confundir `1.500` con `1500`, ni `2026-2027` con dos cifras distintas, ni contar como inventada una cifra que está en el contexto con otro formato. → Task 4.
5. **La matriz se ejecuta en serie**: un modelo cargado a la vez, `keep_alive: 0` al terminar, y la latencia de generación medida sin el juez. → Task 6.
6. **El gate no corre contra tráfico vivo**: se ejecuta contra el candidato antes de `up -d`, y el informe debe llevar el `gitSha` que se va a servir. → Task 7.
7. **Comparar ejecuciones distintas** (otro juez, otro prompt, otra referencia) debe rechazarse con el motivo, no producir un delta engañoso. → Task 6.

---

## Estructura de ficheros

```
fixtures/evaluations/
  questions.json                     # v3: + requiredFacts
  embeddings/manifest.json           # fuentes, chunks, payloads, hashes, vector offsets
  embeddings/vectors.bin             # Float32LE
scripts/
  record-evaluation-vectors.ts       # graba HTML -> chunks -> vectores reales
  eval-audit.ts                      # deriva contra producción
  eval-matrix.ts                     # capa G + matrices + informes
  eval-compare.ts                    # deltas con guardarraíl de identidad
  deploy.sh                          # build -> eval:gate -> up -d
scripts/evaluation/
  evaluation.types.ts                # manifest, report, verdict, check result
  snapshot.ts                        # read/write manifest + vectors.bin
  checks.ts                          # dictamen A (determinista)
  judge.ts                           # dictamen B (phi4:14b)
  report.ts                          # JSON + markdown
  models.ts                          # lista de modelos y proveedores
tests/evaluations/
  evaluation.types.ts                # re-export de tipos + helpers de test
  retrieval.test.ts                  # capa R
docs/adr/0004-…md
docs/superpowers/plans/2026-12-12-…md
reports/evaluations/                 # informes commiteados
Dockerfile                            # nueva etapa `gate`
compose.gpu.yaml                      # servicio `gate`
.claude/skills/deploy-isardvdi/SKILL.md
```

Eliminado al final: `tests/evaluations/spanish-rag.test.ts` y el uso del fake en la evaluación. `tests/support/fake-ollama-server.ts` se conserva para unit y e2e.

---

### Task 1: Instantánea de vectores (formato y grabador)

**Files:**
- Create: `scripts/evaluation/evaluation.types.ts`, `scripts/evaluation/snapshot.ts`, `scripts/record-evaluation-vectors.ts`
- Create: `tests/unit/evaluation-snapshot.test.ts`
- Modify: `package.json` (`fixtures:record-eval-vectors`)

**Interfaces:**
- `interface SnapshotManifest { formatVersion: 1; embeddingModel: string; dimensions: number; distance: "Cosine"; recordedAt: string; sources: SnapshotSource[]; questions: SnapshotQuestion[] }`
- `interface SnapshotSource { key: string; url: string; audience: Audience; academicYear: string; documentId: string; versionId: string; contentHash: string; chunks: SnapshotChunk[] }`
- `interface SnapshotChunk { pointId: string; payload: ChunkPayload; embeddingTextHash: string; offsetBytes: number; lengthFloats: number }`
- `interface SnapshotQuestion { id: string; offsetBytes: number; lengthFloats: number }`
- `loadSnapshot(dir: string): { manifest: SnapshotManifest; vectorOf(offsetBytes: number, lengthFloats: number): number[]; chunkPoints(): VectorPoint[]; questionVector(id: string): number[] }`
- `writeSnapshot(dir: string, manifest: SnapshotManifest, vectors: Float32Array): void`
- `EVAL_SNAPSHOT_NAMESPACE = "…"` (UUID v5 fijo) y helpers `documentIdFor(key)`, `versionIdFor(key)`.

- [ ] **Step 1: Test** `evaluation-snapshot.test.ts`: `manifest and vectors round-trip` (escribe 2 chunks de 4 dims, lee, compara `vectorOf` con tolerancia 1e-6); `vectorOf rejects out-of-range offset`; `chunkPoints returns VectorPoint with payload and vector`; `question vectors are addressable by id`.
- [ ] **Step 2:** `npx vitest run tests/unit/evaluation-snapshot.test.ts` → FAIL.
- [ ] **Step 3:** Implementar `evaluation.types.ts` y `snapshot.ts`. `vectors.bin` = `Float32Array` concatenado; `offsetBytes` en bytes; `lengthFloats === dimensions`. Escribir con `writeFileSync`, leer con `readFileSync` y `Buffer.readFloatLE`.
- [ ] **Step 4:** `record-evaluation-vectors.ts`: leer `fixtures/sources/manifest.json`; extraer y trocear **igual que `IndexingWorker`** (`extractorFor`, `contentHashOf`, `SectionChunker.split`); `embeddingText` es `chunk.embeddingText`; embeber por lotes con `OllamaProvider(config).embedDocuments`; embeber cada pregunta; escribir `fixtures/evaluations/embeddings/`. Rechazar si `chunks.length === 0` o si dos vectores tienen dimensiones distintas.
- [ ] **Step 5:** `npm run fixtures:record-eval-vectors` con `qwen3-embedding:0.6b`. Comprobar tamaño (< 3 MB) y que `manifest.json` es legible por un humano.
- [ ] **Step 6:** `npx vitest run tests/unit/evaluation-snapshot.test.ts` → PASS. Commit `feat(eval): record real embedding snapshot for retrieval tests`.

**Nota:** el hash guardado es `sha256(chunk.embeddingText)`, no `chunk.contentHash` (ese es el hash de la Versión y es idéntico para todos los chunks).

### Task 2: Capa R (recuperación) y sus tres guardas

**Files:**
- Create: `tests/evaluations/retrieval.test.ts`
- Modify: `tests/evaluations/evaluation.types.ts` (re-export de tipos), `package.json` solo si hace falta
- Test: el propio `retrieval.test.ts` contra `tests/support/qdrant-test-context.ts`

**Interfaces:**
- Reutiliza `startQdrantTestContext()`, `QdrantVectorStore`, `loadConfig({...})`, `SectionChunker`, `extractorFor`, `contentHashOf`.
- `interface RetrievalExpectation { id: string; audience: Audience; expectedSourceKeys: string[]; expectedSections: string[]; maxRank?: number }` (adaptar de `EvaluationQuestion`).
- `interface RetrievalResult { id: string; rank: number | null; section: string | null; sourceKey: string | null; topScore: number | null }`

- [ ] **Step 1: Test** (rojo primero): `retrieval.test.ts` con `beforeAll` que carga la instantánea, arranca Qdrant, `ensureCollection(dimensions)` y `upsert(chunkPoints())`.
- [ ] **Step 2:** Guarda (a): recalcular chunks desde las fixtures y comparar `embeddingTextHash` en orden; si difieren, `throw new Error("La instantánea está desfasada: npm run fixtures:record-eval-vectors")`.
- [ ] **Step 3:** Guarda (b): comparar `manifest.sources` con `fixtures/sources/manifest.json` (mismas `key`, `url`, `audience`, `academicYear`; mismo número).
- [ ] **Step 4:** Guarda (c): cada `expectedSourceKeys` de `questions.json` existe en `manifest.sources`; si no, nombrar la pregunta y la Fuente.
- [ ] **Step 5:** Para cada pregunta con `expectedStatus === "found"`: `search(questionVector, allowedIdsFor(audience), 8, 0)`; localizar el primer hit cuyo `payload.section ∈ expectedSections` y cuya Fuente esté en `expectedSourceKeys`; assert `rank !== null && rank <= (maxRank ?? 3)`. Para `not_found`: no se evalúa (es generación).
- [ ] **Step 6:** Al fallar, imprimir una tabla compacta `id | esperado | rank real | topScore | sección recuperada`. `npx vitest run tests/evaluations/retrieval.test.ts` → PASS sin Ollama.
- [ ] **Step 7:** Commit `test(eval): gate retrieval with recorded real vectors`.

**Nota:** `allowedIdsFor(audience)` usa los `versionId` sintéticos del manifiesto, no SQLite; el filtrado real por Audiencia ya lo cubren los tests de contrato y de lifecycle. Documentarlo en el test.

### Task 3: `eval:audit` (deriva contra producción)

**Files:**
- Create: `scripts/eval-audit.ts`, `scripts/evaluation/audit.types.ts`
- Create: `tests/unit/eval-audit.test.ts`
- Modify: `package.json` (`eval:audit`)

**Interfaces:**
- `interface AuditReport { manifestSources: number; productionSources: number | null; changed: string[]; missing: string[]; addedInProduction: string[]; recordedAt: string; ageDays: number }`
- `auditFixtures({ fetchImpl, manifest, snapshot }): Promise<AuditReport>`; separar la parte de red para poder testearla con el `fixture-source-server`.

- [ ] **Step 1: Test** con `startFixtureSourceServer`: `detects a changed page` (modificar un HTML servido), `detects a 404`, `detects a source added to production only` (lista de Admin API simulada), `reports age in days`.
- [ ] **Step 2:** Implementar: leer manifiesto y snapshot; para cada URL, `SafeFetcher` + `extractorFor` + `contentHashOf` y comparar con el `contentHash` grabado; si `ADMIN_BASE_URL` y `ADMIN_AUTH_TOKEN` están definidos, `GET /api/v1/admin/sources` y comparar inventario.
- [ ] **Step 3:** Salida legible (✔/✖ por Fuente), `--json`, y `--check` que sale con código 1 si hay deriva.
- [ ] **Step 4:** `npx vitest run tests/unit/eval-audit.test.ts` → PASS. Commit `feat(eval): audit fixture and production source drift`.

### Task 4: Conjunto de referencia v3 y dictamen A

**Files:**
- Modify: `fixtures/evaluations/questions.json` (schema v3), `tests/evaluations/evaluation.types.ts`
- Create: `scripts/evaluation/checks.ts`, `tests/unit/evaluation-checks.test.ts`

**Interfaces:**
- `interface EvaluationQuestion { id; question; audience; expectedStatus; expectedSourceKeys; expectedSections; requiredFacts: string[] }`
- `interface InjectedChunk { chunkId: string; text: string }`
- `interface AnswerChecks { passed: boolean; failures: CheckFailure[] }`
- `interface CheckFailure { code: "STATUS" | "MISSING_FACT" | "INVENTED_NUMBER" | "FOREIGN_CITATION" | "URL_IN_ANSWER"; detail: string }`
- `checkAnswer(input: { question: EvaluationQuestion; response: QuestionResponse; injected: InjectedChunk[]; injectedIds: Set<string> }): AnswerChecks`

- [ ] **Step 1: Añadir `requiredFacts`** a las cinco preguntas `found` con los hechos ya verificados en `spanish-rag.test.ts:180` y en las fixtures (p. ej. `["2 al 9 de julio de 2026"]`, `["600 horas"]`, `["60%", "ECTS"]`). `not_found` lleva `[]`. Subir `schema` a `connectia-evaluation-questions/v3`.
- [ ] **Step 2: Test** `evaluation-checks.test.ts`: `passes when every required fact is present`; `fails naming the missing fact`; `fails when the answer invents a number not in the context`; `accepts 1.500 when the context says 1500`; `fails when a citation is outside the injected set`; `fails on a URL`; `not_found requires no answer and no citations`.
- [ ] **Step 3:** Implementar `checks.ts` con normalización: minúsculas, sin diacríticos (NFD), espacios colapsados, y separadores de miles (`1.500` y `1,500` → `1500`). Extraer cifras con `/\d+(?:[.,]\d+)?%?/g` **después** de normalizar. Los `requiredFacts` se comparan sobre el texto normalizado, como subcadena.
- [ ] **Step 4:** `npx vitest run tests/unit/evaluation-checks.test.ts` → PASS. Commit `feat(eval): add required facts and deterministic answer checks`.

### Task 5: Capa G con contexto fijado y juez sin referencia

**Files:**
- Create: `scripts/evaluation/judge.ts`, `scripts/evaluation/models.ts`
- Create: `tests/unit/evaluation-judge.test.ts`
- Modify: `scripts/evaluation/evaluation.types.ts`, `.env.example`, `src/config/config.types.ts` + `src/config/env.ts` (`JUDGE_MODEL`, `JUDGE_PROMPT_VERSION`, `JUDGE_FAITHFULNESS_THRESHOLD`, `JUDGE_RELEVANCY_THRESHOLD`; todas con defecto) si se quieren validar por config; si no, leerlas en el script.

**Interfaces:**
- `interface JudgeVerdict { faithfulness: number; answerRelevancy: number; unsupportedClaims: string[] }`
- `judgeAnswer(deps, input: { question: string; context: InjectedChunk[]; answer: string }): Promise<JudgeVerdict>`
- `JUDGE_PROMPT_VERSION = 1`; el prompt prohíbe conocimiento externo y exige JSON.
- `runAnswer(model, question, snapshot): Promise<RepetitionResult>`: construye `QuestionService` con `model: providerFor(model)`, `vectorStore: { search: async () => pinnedHits }`, `sources: { citationContext: () => citationContextFromSnapshot }`, `gate: { run: (fn) => fn() }`, `traces: undefined`, `diagnostics: undefined`, `topK: 8`, `scoreThreshold: 0`.

- [ ] **Step 1: Test** `evaluation-judge.test.ts` con un servidor HTTP mínimo: `parses a valid verdict`; `clamps out-of-range scores`; `rejects a verdict without both scores`; `does not include the expected answer in the request body` (inspeccionar el body recibido).
- [ ] **Step 2:** Implementar `judge.ts` con `ChatOllama({ baseUrl, model: JUDGE_MODEL, temperature: 0 })` y `format: "json"` si la versión lo soporta; si no, instrucción + `parseModelJson`. Validar con zod.
- [ ] **Step 3:** Implementar `models.ts`: `EVAL_CHAT_MODELS` (defecto `gemma3:4b,gemma3:12b,qwen3:8b,qwen3:14b`), `providerFor(model)` clonando `AppConfig` con `OLLAMA_CHAT_MODEL = model`.
- [ ] **Step 4:** Implementar `runAnswer` y verificar con un test live opcional (`EVAL_LIVE=true`) de una sola pregunta contra `gemma3:12b`, sin escribir informe.
- [ ] **Step 5:** `npx vitest run tests/unit/evaluation-judge.test.ts` → PASS. Commit `feat(eval): add reference-free judge and pinned-context answer harness`.

### Task 6: Matriz, informes y comparación

**Files:**
- Create: `scripts/eval-matrix.ts`, `scripts/eval-compare.ts`, `scripts/evaluation/report.ts`
- Create: `tests/unit/evaluation-report.test.ts`
- Modify: `package.json` (`eval:matrix`, `eval:gate`, `eval:compare`), `.gitignore` (no ignorar `reports/`)

**Interfaces:**
- `interface EvaluationReport { schema: "connectia-evaluation-report/v1"; recordedAt: string; gitSha: string; identity: ReportIdentity; models: ModelReport[] }`
- `interface ReportIdentity { referenceHash: string; snapshotVersion: number; embeddingModel: string; promptVersion: string; promptHash: string; judgeModel: string; judgePromptVersion: number; repetitions: number; topK: number; scoreThreshold: number; faithfulnessThreshold: number; relevancyThreshold: number }`
- `interface ModelReport { model: string; questions: QuestionReport[]; summary: ModelSummary }`
- `interface QuestionReport { id: string; passed: number; repetitions: RepetitionResult[] }`
- `RepetitionResult = { status; checks: AnswerChecks; judge: JudgeVerdict | null; answer: string | null; citationIds: string[]; tokens: {input: number|null; output: number|null}; latencyMs: number }`

- [ ] **Step 1: Test** `evaluation-report.test.ts`: `renders a markdown table with 2/3 per question`; `summary counts questions passed`; `compare rejects a run with a different judge model and names it`; `compare prints per-question deltas when identities match`.
- [ ] **Step 2:** Implementar `report.ts` (JSON + markdown + `compareReports`). La identidad incluye `sha256(questions.json)` como `referenceHash`.
- [ ] **Step 3:** `eval-matrix.ts`: por cada modelo, en serie, 3 repeticiones por pregunta; tras terminar un modelo, descargarlo con `POST /api/generate {model, keep_alive: 0}`; medir latencia solo del `ask`; escribir `reports/evaluations/<YYYY-MM-DD>-<sha7>.json` y `.md`. `--gate` limita a `OLLAMA_CHAT_MODEL` y sale con código 1 si alguna pregunta < 2/3.
- [ ] **Step 4:** `eval-compare.ts`: carga dos JSON, compara identidades y muestra deltas por modelo y pregunta; exit 2 si la identidad difiere.
- [ ] **Step 5:** `npx vitest run tests/unit/evaluation-report.test.ts` → PASS. Commit `feat(eval): add model matrix, committed reports and guarded comparison`.

### Task 7: Gate de deploy, limpieza del fake y documentación

**Files:**
- Create: `scripts/deploy.sh`, etapa `gate` en `Dockerfile`, servicio `gate` en `compose.gpu.yaml`
- Modify: `.claude/skills/deploy-isardvdi/SKILL.md`, `README.md` (§10 Tests), `docs/operations/isardvdi-gpu.md`
- Delete: `tests/evaluations/spanish-rag.test.ts`

- [ ] **Step 1:** `Dockerfile`: `FROM dev AS gate`, `COPY src ./src`, `COPY scripts ./scripts`, `COPY fixtures ./fixtures`, `RUN mkdir -p /app/reports && chown -R node:node /app/reports`, `CMD ["npm","run","eval:gate"]`.
- [ ] **Step 2:** `compose.gpu.yaml`: servicio `gate` con `profiles: ["gate"]`, `build.target: gate`, `env_file: .env`, `OLLAMA_BASE_URL`, `volumes: [./reports:/app/reports]`, `depends_on: ollama`.
- [ ] **Step 3:** `scripts/deploy.sh`: `set -euo pipefail`; `git pull --ff-only`; `SHA=$(git rev-parse HEAD)`; `docker compose -f compose.yaml -f compose.gpu.yaml build`; `EVAL_GIT_SHA="$SHA" docker compose … --profile gate run --rm gate npm run eval:gate`; comprobar que `reports/evaluations/*-${SHA:0:7}.json` existe y que `gitSha === SHA`; solo entonces `up -d`.
- [ ] **Step 4:** Actualizar el skill de deploy: el gate va entre build y `up -d`; si falla, no se sirve y la versión anterior sigue viva; nunca correr el gate contra tráfico vivo.
- [ ] **Step 5:** Borrar `spanish-rag.test.ts`; mover cualquier aserción de contrato que siga siendo útil a `tests/integration/` con modelo scripted; confirmar que `fake-ollama-server` solo lo usan unit y e2e.
- [ ] **Step 6:** `README.md` §10: comandos nuevos (`fixtures:record-eval-vectors`, `test:evaluations` = capa R, `eval:matrix`, `eval:gate`, `eval:compare`, `eval:audit`) y por qué la capa G no está en CI.
- [ ] **Step 7:** Verificación final: `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:evaluations`, y `npm run eval:audit` (informativo). Commit `feat(eval)!: split evaluation into retrieval and generation layers`.

---

## Notas de implementación

- **Modelos de la matriz:** `gemma3:4b` y `gemma3:12b` comparten familia; `qwen3:8b` y `qwen3:14b`, otra. El juez (`phi4:14b`) es una tercera familia, fuera de la matriz.
- **Descarga:** `ollama pull gemma3:4b`, `ollama pull qwen3:8b`, `ollama pull qwen3:14b`, `ollama pull phi4:14b`. `gemma3:12b` y `qwen3-embedding:0.6b` ya están.
- **Coste esperado:** 4 modelos × 3 repeticiones × 6 preguntas = 72 generaciones y 66 juicios (las `not_found` no se juzgan). Serializado, en una sesión.
- **Por qué el contexto se fija en la capa G:** si el test recupera de verdad, un fallo de respuesta puede ser de recuperación o de generación. Con `search` fijo, el único culpable posible es la generación.
- **Por qué el juez no ve la respuesta esperada:** para no repetir el sesgo documentado en el proyecto de referencia, donde seis respuestas esperadas tuvieron que reescribirse para separar "el asistente mejoró" de "el juez penalizaba hechos no pedidos".
