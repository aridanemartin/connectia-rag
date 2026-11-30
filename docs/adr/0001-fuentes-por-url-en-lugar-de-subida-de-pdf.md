---
status: accepted
date: 2026-11-29
---

# Fuentes por URL en lugar de subida de PDF

El centro publica su documentación en Google Sites y Google Docs, no en PDFs, y cambia esas páginas sin avisar. Por eso el RAG deja de recibir PDFs por `POST /api/v1/indexing/jobs` y pasa a obtener él mismo el contenido de **Fuentes** (URLs dadas de alta con la API de administración), que comprueba cada hora y vuelve a indexar cuando cambia el texto extraído. Esto invierte la responsabilidad del spec original (`docs/superpowers/specs/2026-08-15-connectia-rag-demo-design.md`, sección 5): ya no es el consumidor quien crea los `documentId`/`versionId` y decide cuándo activar una Versión, sino el RAG, que activa automáticamente las Versiones candidatas que superan unas comprobaciones de seguridad. Los consumidores solo preguntan.

## Considered Options

- **Mantener la subida de PDF y pedir al organismo que exporte sus páginas.** Descartada: les obliga a un trabajo manual que se repetiría con cada cambio. Además, los PDFs impresos desde Sites pierden los títulos y arrastran la plantilla de la web, y los chunks se quedarían desfasados en cuanto alguien edite una página.
- **Convivir: subida de PDF más Fuentes por URL.** Descartada por ahora. Habría que mantener dos formas de ingesta y dos formatos de cita (con y sin página) para un caso que el organismo no necesita. Si los PDFs vuelven, se añadirán como otro tipo de extractor de Fuente, no como subida.
- **Sincronizar las Fuentes automáticamente desde el Doc «Documentación ConnectIA».** Descartada. Un error de redacción en «Accesible para…» expondría contenido de `teacher` a `guest` sin que nadie lo revise. Las Fuentes se gestionan a mano desde la colección de Bruno.

## Consequences

- Cambio incompatible del contrato: desaparecen la subida multipart y el campo `page` de las citas, y aparecen `sourceUrl`, `links` y `checkedAt`. `section` pasa a ser obligatoria.
- El servidor hace peticiones salientes. Para evitar SSRF contra servicios internos como Qdrant u Ollama, solo se aceptan URLs `https` de dominios permitidos y se valida cada redirección.
- Dar de alta, cambiar o borrar Fuentes decide qué responde el RAG en nombre del centro. Por eso la API de administración usa su propio `ADMIN_AUTH_TOKEN` y queda desactivada si no está configurado.
- La evaluación deja de usar el corpus ficticio en PDF y pasa a copias grabadas de las Fuentes reales.
