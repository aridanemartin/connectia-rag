# Project Conventions

## Type Organization

**All interfaces, type aliases, and `as const` enums MUST live in a dedicated `.types.ts` file.**

- Each module directory (e.g., `src/questions/`, `src/documents/`) should have a `<module>.types.ts` file alongside its implementation files.
- Implementation files (`.ts`) must NOT contain `interface` or `type` declarations — import them from the `.types.ts` file instead.
- Constants derived from types (e.g., `as const` arrays used to derive union types) also belong in the `.types.ts` file.

### Example

**Wrong** — types defined in an implementation file:
```ts
// src/questions/question.service.ts
interface QuestionRequest {
  query: string;
  topK: number;
}

export async function askQuestion(req: QuestionRequest) { ... }
```

**Correct** — types extracted to a dedicated file:
```ts
// src/questions/questions.types.ts
export interface QuestionRequest {
  query: string;
  topK: number;
}
```
```ts
// src/questions/question.service.ts
import type { QuestionRequest } from "./questions.types.js";

export async function askQuestion(req: QuestionRequest) { ... }
```

### Naming Convention

| Pattern | Example |
|---|---|
| Single-module types | `questions.types.ts`, `config.types.ts` |
| Multi-entity types | `document.types.ts` |
| Shared types | `src/shared/shared.types.ts` |

### Rules

1. One `.types.ts` file per module directory — consolidate all types for that module in one place.
2. Use `export type` / `export interface` — types must be importable.
3. Class definitions (including custom Error classes) may stay in implementation files OR move to `.types.ts` if they are purely structural/data types with no logic.
4. If a type is used across multiple modules, it stays in the `.types.ts` of the module that owns the concept (e.g. `Audience` in `access/access.types.ts`) and other modules import it following the dependency rules below. Only concept-free utilities (e.g. `Clock`) go in `src/shared/shared.types.ts`.
5. Always use `import type { ... }` when importing from `.types.ts` files.

## Class Documentation

**Every class MUST have a TSDoc comment describing its responsibility.**

- Use `/** ... */` blocks above the class declaration, not `// ...` single-line comments.
- Include `@param`, `@returns`, and `@throws` tags where they add clarity, but keep the description concise (one to a few sentences of purpose plus tag lines).
- Document the class's key public methods and constructor if not obvious from the name.

### Example

**Wrong** — undocumented class:
```ts
export class QuestionService {
  constructor(private readonly deps: QuestionServiceDependencies) {}
  async ask(question: string): Promise<QuestionResponse> { ... }
}
```

**Correct** — TSDoc describing responsibility:
```ts
/**
 * Answers grounded questions: embeds the query, searches the vector store
 * over allowed versions, has the model decide an answer, validates citations
 * with one repair attempt, and records diagnostics. Key method: ask(...).
 */
export class QuestionService {
  constructor(private readonly deps: QuestionServiceDependencies) {}
  async ask(question: string): Promise<QuestionResponse> { ... }
}
```

## Module Architecture

> Target structure agreed on 2026-12-06. The migration from the previous
> layout (`rag/`, `workers/`, `persistence/repositories/`) is in progress;
> new code must already follow these rules.

The top level of `src/` reads as an index: domain modules named after the
glossary in `CONTEXT.md`, then the HTTP layer, then infrastructure adapters,
then cross-cutting concerns.

```
src/
  access/        Audiencia, Token de consumidor, Audiencia máxima (pure rules)
  sources/       Fuente + Comprobación: URL, safe fetcher, extractors,
                 text normalization/hash, check service, scheduler,
                 source.repository
  documents/     Documento + Versión (candidata → activa → archivada):
                 chunker, indexing/cleanup workers, activation policy,
                 academic-year guard, lifecycle, version diff,
                 document/indexing-job/cleanup repositories
  questions/     Answering a question: question service, prompt,
                 answer schema, citations
  api/           HTTP only: app.ts, middleware/, routes/*.routes.ts,
                 schemas/*.schemas.ts, openapi.ts
  infra/
    persistence/   SQLite connection, migrate, migrations/*.sql
    vector-store/  Qdrant adapter + VectorStore port
    models/        Ollama adapter + generation gate + ModelProvider port
  health/  diagnostics/  config/  shared/
  composition/   createComposition(): the only place that wires concrete
                 implementations together
  server.ts      entry point (startup and graceful shutdown)
```

### Where things go

- A repository, worker or policy lives in the **domain module whose concept it
  serves**, not in a technical folder. There is no `repositories/`,
  `workers/` or `services/` folder.
- `sources/` ends when it enqueues "there is new extracted text for this
  Fuente". Everything about a Versión from then on belongs to `documents/`.
- `api/` stays centralized because it is the public contract. Routers only
  validate input, call the domain and map errors to HTTP. Business logic
  (e.g. diffing two Versions) belongs in the domain module.
- Request/response Zod schemas live once in `api/schemas/` and are imported
  by both the routers and `openapi.ts`, so what is documented is exactly what
  is validated.
- File suffixes say what a file is: `.types.ts`, `.service.ts`,
  `.repository.ts`, `.worker.ts`, `.routes.ts`, `.schemas.ts`.

### Dependency rules

1. **A `.types.ts` file may only import from other `.types.ts` files.** If a
   type needs part of an implementation (e.g. `Pick<SourceRepository, "get">`),
   declare a port interface (e.g. `SourceReader`) in the `.types.ts` of the
   consuming module instead.
2. **Dependencies between modules point one way:**
   ```
   shared ← access ← sources ← documents ← questions
   ```
   - Domain modules never import from `api/` or `composition/`.
   - Domain modules may only import the `.types.ts` of `infra/*`, never its
     implementations.
   - Only `composition/` instantiates concrete adapters
     (`new QdrantVectorStore(...)`, `new OllamaProvider(...)`, repositories).
   - `api/` may depend on domain modules; nothing depends on `api/` except
     `composition/` and `server.ts`.

These rules are enforced by `tests/contract/architecture.test.ts`, which
parses the imports under `src/**` and fails naming the offending file and
rule. Do not weaken the test to make a change pass; move the code or add a
port instead.

### Tests

- `tests/` stays separate from `src/` so tests never end up in `dist/` or the
  production image.
- `tests/unit/` mirrors the module folders of `src/`
  (`tests/unit/sources/source-url.test.ts`).
- `tests/integration/`, `tests/e2e/`, `tests/contract/` stay flat: their
  tests cross modules and are named after the flow they cover.
