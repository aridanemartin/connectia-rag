import type { Cheerio, CheerioAPI } from "cheerio";
import type { AnyNode, Element } from "domhandler";
import type {
  ExtractedBlock,
  ExtractedLink,
  Segment,
} from "./sources.types.js";

const headingSelector = "h1,h2,h3,h4,h5,h6";
const blockSelector = `${headingSelector},p,li,img`;

/** Collapses every run of whitespace (including nbsp) into one space. */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Resolves an href against the page URL, unwrapping google.com/url redirects. */
export function resolveHref(
  href: string | undefined,
  pageUrl: URL,
): string | null {
  if (!href || href.startsWith("#")) return null;
  let url: URL;
  try {
    url = new URL(href, pageUrl);
  } catch {
    return null;
  }
  if (url.hostname.endsWith("google.com") && url.pathname === "/url") {
    const target = url.searchParams.get("q") ?? url.searchParams.get("url");
    if (target) {
      try {
        url = new URL(target, pageUrl);
      } catch {
        return null;
      }
    }
  }
  if (!["http:", "https:", "mailto:", "tel:"].includes(url.protocol))
    return null;
  return url.href;
}

/**
 * Reads an element's inline content into text segments with their links.
 * Nested lists are skipped and <br> reads as a space. A link glued to an
 * uppercase word ("file.pdfNext sentence") starts a new segment, because the
 * exports drop the boundary between a link and the text that follows it.
 */
function segmentsOf($: CheerioAPI, element: Element, pageUrl: URL): Segment[] {
  const segments: Segment[] = [{ text: "", links: [] }];
  let afterLink = false;
  const walk = (node: AnyNode): void => {
    if (node.type === "text") {
      const text = node.data;
      if (text.length === 0) return;
      const current = segments[segments.length - 1] as Segment;
      if (afterLink && /^\p{Lu}/u.test(text) && !/\s$/.test(current.text)) {
        segments.push({ text: "", links: [] });
      }
      afterLink = false;
      (segments[segments.length - 1] as Segment).text += text;
      return;
    }
    if (node.type !== "tag") return;
    const tag = node.tagName.toLowerCase();
    if (tag === "ul" || tag === "ol") return;
    if (tag === "br") {
      (segments[segments.length - 1] as Segment).text += " ";
      return;
    }
    if (tag === "a") {
      afterLink = false;
      const url = resolveHref($(node).attr("href"), pageUrl);
      if (url) {
        (segments[segments.length - 1] as Segment).links.push({
          text: normalizeText($(node).text()),
          url,
        });
      }
    }
    for (const child of node.children) walk(child);
    if (tag === "a") afterLink = true;
  };
  for (const child of element.children) walk(child);
  return segments;
}

function imageLinks(
  $: CheerioAPI,
  image: Element,
  pageUrl: URL,
): ExtractedLink[] {
  const anchor = $(image).closest("a");
  const url = resolveHref(anchor.attr("href"), pageUrl);
  return url ? [{ text: normalizeText(anchor.text()), url }] : [];
}

/**
 * Walks `root` in document order and emits heading, paragraph, list item and
 * image blocks. `headingText` lets the caller rewrite heading text (e.g. to
 * add list numbering).
 */
export function collectBlocks(
  $: CheerioAPI,
  root: Cheerio<AnyNode>,
  pageUrl: URL,
  headingText: (heading: Element, text: string) => string = (_, text) => text,
): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  root.find(blockSelector).each((_, node) => {
    const element = $(node);
    const tag = node.tagName.toLowerCase();
    if (tag === "img") {
      const src = element.attr("src") ?? "";
      if (src.startsWith("data:")) return;
      blocks.push({
        kind: "image",
        level: null,
        text: normalizeText(element.attr("alt") ?? ""),
        links: imageLinks($, node, pageUrl),
      });
      return;
    }
    if (tag === "li" && element.find(headingSelector).length > 0) return;
    if (tag === "p" && element.closest("li").length > 0) return;
    const isHeading = /^h[1-6]$/.test(tag);
    for (const segment of segmentsOf($, node, pageUrl)) {
      const text = normalizeText(segment.text);
      if (!text) continue;
      blocks.push({
        kind: isHeading ? "heading" : tag === "li" ? "list_item" : "paragraph",
        level: isHeading ? Number(tag[1]) : null,
        text: isHeading ? headingText(node, text) : text,
        links: segment.links,
      });
    }
  });
  return blocks;
}
