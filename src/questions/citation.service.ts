import type { SearchHit } from "../infra/vector-store/vector-store.types.js";
import type { SourceCitationContext } from "../sources/sources.types.js";
import type { Citation } from "./questions.types.js";

export type { Citation } from "./questions.types.js";

const EXCERPT_MAX_LENGTH = 300;

function trimExcerpt(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return text.slice(0, maxLength);
}

function deduplicateByScore(hits: readonly SearchHit[]): SearchHit[] {
  const seen = new Map<string, SearchHit>();
  for (const hit of hits) {
    const existing = seen.get(hit.id);
    if (!existing || hit.score > existing.score) {
      seen.set(hit.id, hit);
    }
  }
  return Array.from(seen.values());
}

export function buildCitations(
  citedChunkIds: readonly string[],
  retrievedHits: readonly SearchHit[],
  citationContext: ReadonlyMap<string, SourceCitationContext>,
): Citation[] {
  const hitsById = new Map<string, SearchHit>();
  for (const hit of retrievedHits) {
    hitsById.set(hit.id, hit);
  }

  const seen = new Set<string>();
  const citations: Citation[] = [];

  for (const chunkId of citedChunkIds) {
    if (seen.has(chunkId)) {
      continue;
    }
    seen.add(chunkId);

    const hit = hitsById.get(chunkId);
    if (!hit) {
      continue;
    }

    const source = citationContext.get(hit.payload.versionId);
    if (!source) {
      throw Object.assign(
        new Error(
          `No se ha encontrado el contexto de la Fuente para la versión ${hit.payload.versionId}`,
        ),
        { code: "CITATION_CONTEXT_MISSING" },
      );
    }

    citations.push({
      documentId: hit.payload.documentId,
      versionId: hit.payload.versionId,
      documentTitle: hit.payload.documentTitle,
      section: hit.payload.section,
      sectionPath: [...hit.payload.sectionPath],
      academicYear: hit.payload.academicYear,
      excerpt: trimExcerpt(hit.payload.text, EXCERPT_MAX_LENGTH),
      sourceUrl: source.sourceUrl,
      links: hit.payload.links.map((link) => ({ ...link })),
      checkedAt: source.checkedAt,
    });
  }

  return citations;
}

export function deduplicateHits(hits: readonly SearchHit[]): SearchHit[] {
  return deduplicateByScore(hits);
}
