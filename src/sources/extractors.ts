import { GoogleDocExtractor } from "./google-doc.extractor.js";
import { GoogleSitesExtractor } from "./google-sites.extractor.js";
import type { SourceExtractor, SourceKind } from "./sources.types.js";

const extractors: Record<SourceKind, SourceExtractor> = {
  google_sites: new GoogleSitesExtractor(),
  google_doc: new GoogleDocExtractor(),
};

/** Returns the extractor that understands the given Source kind. */
export function extractorFor(kind: SourceKind): SourceExtractor {
  return extractors[kind];
}
