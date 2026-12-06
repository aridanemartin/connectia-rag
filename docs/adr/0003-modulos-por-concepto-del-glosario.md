---
status: accepted
date: 2026-12-06
---

# Módulos por concepto del glosario, con `api/` e `infra/` aparte

Para entender una Fuente o una Versión había que saltar entre `sources/`, `persistence/repositories/`, `workers/` y `api/routes/admin.ts`, y los `.types.ts` importaban implementaciones hasta formar un ciclo que enlazaba todo con todo. Por eso `src/` se organiza en módulos que llevan el nombre de los conceptos de `CONTEXT.md` (`access/`, `sources/`, `documents/`, `questions/`) y contienen *todo* lo suyo —repositorios, workers, políticas—, mientras que la capa HTTP sigue centralizada en `api/` y los adaptadores de SQLite, Qdrant y Ollama viven en `infra/`. Dos reglas, comprobadas por `tests/contract/architecture.test.ts`, impiden que vuelva a degradarse: un `.types.ts` solo importa de otros `.types.ts`, y las dependencias entre módulos van en un único sentido (`shared ← access ← sources ← documents ← questions`; solo `composition/` instancia implementaciones concretas).

## Considered Options

- **Módulos completos, con las rutas HTTP dentro de cada dominio.** Descartada: `api/` es el contrato que consume el alumnado, y `openapi.ts`, la autenticación y los tests de contrato se repartirían entre módulos sin ganar nada en un servicio de ~11k líneas.
- **Solo arreglos puntuales (mover la composición, partir `admin.ts`).** Descartada: deja los repositorios y workers lejos de su concepto, que era lo que más costaba al navegar.
- **Carpetas por tipo técnico (`services/`, `repositories/`).** Descartada: dispersa módulos cohesivos y choca con la convención de un `.types.ts` por módulo.
- **Tests unitarios colocados junto al código.** Descartada: `tsconfig` compila `src/**` a `dist/` y el `Dockerfile` copia `src/`, así que los tests acabarían en la imagen de producción. `tests/unit/` replica en su lugar la estructura de `src/`.
- **`dependency-cruiser` para las reglas de dependencias.** Descartada por ahora: un test de contrato sin dependencias nuevas basta para trece carpetas.

## Consequences

- Las reglas de negocio no viven en los routers: el diff entre Versiones está en `documents/`, y la resolución de la Audiencia máxima de un token, en `access/`.
- Los esquemas Zod de peticiones y respuestas viven una sola vez en `api/schemas/` y los usan tanto los routers como `openapi.ts`; la documentación publicada pasa a coincidir con lo que se valida.
- Las migraciones SQL se mueven a `src/infra/persistence/migrations`, y el `Dockerfile` tiene que copiarlas desde esa ruta.
