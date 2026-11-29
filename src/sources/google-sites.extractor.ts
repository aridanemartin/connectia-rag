import * as cheerio from "cheerio";
import { collectBlocks, normalizeText } from "./html-blocks.js";
import type { ExtractedDocument, SourceExtractor } from "./sources.types.js";

/**
 * Extracts the content of a published Google Sites page. The page content
 * lives in `<section>` elements; header, menus, cookie banner and footer
 * ("Report abuse", "Page details", "Embedded Files") sit outside them.
 */
export class GoogleSitesExtractor implements SourceExtractor {
  readonly kind = "google_sites" as const;

  extract(html: string, pageUrl: URL): ExtractedDocument {
    const $ = cheerio.load(html);
    const sections = $("section");
    const root = sections.length > 0 ? sections : $("body");
    return {
      title: normalizeText($("title").first().text()),
      blocks: collectBlocks($, root, pageUrl),
    };
  }
}
