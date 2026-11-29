import * as cheerio from "cheerio";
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
 * the export renders the number with CSS only. Page header and footer (first
 * and last top-level div) and the repeated address footer are dropped.
 */
export class GoogleDocExtractor implements SourceExtractor {
  readonly kind = "google_doc" as const;

  extract(html: string, pageUrl: URL): ExtractedDocument {
    const $ = cheerio.load(html);
    const body = $("body");
    const children = body.children();
    if (children.length > 2) {
      for (const edge of [children.first(), children.last()]) {
        if (edge.is("div")) edge.remove();
      }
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

function dropFooter(blocks: ExtractedBlock[]): void {
  while (blocks.length > 0) {
    const last = blocks[blocks.length - 1];
    if (last?.kind !== "paragraph" || !footerPattern.test(last.text)) return;
    blocks.pop();
  }
}
