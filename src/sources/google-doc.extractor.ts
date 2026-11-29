import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import { collectBlocks, normalizeText } from "./html-blocks.js";
import type {
  ExtractedBlock,
  ExtractedDocument,
  SourceExtractor,
} from "./sources.types.js";

const footerPattern = /telfs?\b|\bfax\b|^www\.\S+$|^avda\./i;

/**
 * Extracts a Google Docs HTML export. Section titles are real h1-h6 tags;
 * headings inside an ordered list get their list number ("1. ...") because
 * the export renders the number with CSS only. Letterhead divs (table/images,
 * no headings) and address-footer divs at the edges of the body are dropped,
 * as are trailing address paragraphs.
 */
export class GoogleDocExtractor implements SourceExtractor {
  readonly kind = "google_doc" as const;

  extract(html: string, pageUrl: URL): ExtractedDocument {
    const $ = cheerio.load(html);
    const body = $("body");
    for (const edge of [body.children().first(), body.children().last()]) {
      if (isPageChrome($, edge)) edge.remove();
    }
    const blocks = collectBlocks($, body, pageUrl, (heading, text) => {
      const item = $(heading).closest("li");
      const list = item.parent("ol");
      if (list.length === 0) return text;
      const start = Number(list.attr("start") ?? 1);
      return `${start + item.index()}. ${text}`;
    });
    dropFooter(blocks);
    const title =
      normalizeText($("title").first().text()) ||
      blocks.find((block) => block.kind === "heading")?.text ||
      "";
    return { title, blocks };
  }
}

/** Letterhead (table/images, no headings) or address footer divs. */
function isPageChrome(
  $: cheerio.CheerioAPI,
  edge: cheerio.Cheerio<AnyNode>,
): boolean {
  if (!edge.is("div") || edge.find("h1,h2,h3,h4,h5,h6").length > 0)
    return false;
  if (edge.find("table,img").length > 0) return true;
  const paragraphs = edge
    .find("p")
    .map((_, p) => normalizeText($(p).text()))
    .get()
    .filter(Boolean);
  return (
    paragraphs.length > 0 &&
    paragraphs.every((text) => footerPattern.test(text))
  );
}

function dropFooter(blocks: ExtractedBlock[]): void {
  while (blocks.length > 0) {
    const last = blocks[blocks.length - 1];
    if (last?.kind !== "paragraph" || !footerPattern.test(last.text)) return;
    blocks.pop();
  }
}
