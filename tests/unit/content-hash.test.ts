import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contentHashOf,
  normalizedDocumentText,
} from "../../src/sources/content-hash.js";
import { extractorFor } from "../../src/sources/extractors.js";
import type {
  ExtractedBlock,
  ExtractedDocument,
  FixtureSource,
} from "../../src/sources/sources.types.js";

const SOURCES_DIR = fileURLToPath(
  new URL("../../fixtures/sources", import.meta.url),
);
const manifest = JSON.parse(
  readFileSync(join(SOURCES_DIR, "manifest.json"), "utf-8"),
) as FixtureSource[];
const source = manifest.find((entry) => entry.key === "curso-python");
if (!source) throw new Error("Missing curso-python fixture");
const pageUrl = new URL(source.url);
const html = readFileSync(join(SOURCES_DIR, "curso-python.html"), "utf-8");

function extractHtml(content: string): ExtractedDocument {
  return extractorFor("google_sites").extract(content, pageUrl);
}

function block(
  kind: ExtractedBlock["kind"],
  text: string,
  links: ExtractedBlock["links"] = [],
): ExtractedBlock {
  return { kind, level: null, text, links };
}

describe("content hash", () => {
  it("hash is stable across volatile html", () => {
    const volatile = html
      .replace(/<p /g, '<p data-volatile="abc123" ')
      .replace(/<div /g, '<div data-ved="xyz" ')
      .replace("</body>", "<script>window.nonce=42;</script></body>")
      .replace("<body", "<script>var t=Date.now();</script><body");
    expect(volatile).not.toBe(html);
    expect(contentHashOf(extractHtml(volatile))).toBe(
      contentHashOf(extractHtml(html)),
    );
  });

  it("hash changes when a date changes", () => {
    const changed = html.replace("3 de julio", "4 de julio");
    expect(changed).not.toBe(html);
    expect(contentHashOf(extractHtml(changed))).not.toBe(
      contentHashOf(extractHtml(html)),
    );
  });

  it("hash is a sha256 hex digest", () => {
    expect(contentHashOf(extractHtml(html))).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hash changes when a link url changes", () => {
    const a: ExtractedDocument = {
      title: "t",
      blocks: [
        block("paragraph", "Inscripción", [
          { text: "aquí", url: "https://a.example/1" },
        ]),
      ],
    };
    const b: ExtractedDocument = {
      title: "t",
      blocks: [
        block("paragraph", "Inscripción", [
          { text: "aquí", url: "https://a.example/2" },
        ]),
      ],
    };
    expect(contentHashOf(a)).not.toBe(contentHashOf(b));
  });

  it("normalizedDocumentText skips images and joins blocks by newline", () => {
    const doc: ExtractedDocument = {
      title: "t",
      blocks: [
        block("heading", "Título"),
        block("image", "logo"),
        block("paragraph", "Hola   mundo"),
      ],
    };
    expect(normalizedDocumentText(doc)).toBe("Título\nHola mundo");
  });
});
