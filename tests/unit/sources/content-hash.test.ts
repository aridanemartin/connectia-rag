import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contentHashOf,
  normalizedDocumentText,
  normalizeExtractedText,
} from "../../../src/sources/content-hash.js";
import { extractorFor } from "../../../src/sources/extractors.js";
import type {
  ExtractedBlock,
  ExtractedDocument,
  FixtureSource,
} from "../../../src/sources/sources.types.js";

const SOURCES_DIR = fileURLToPath(
  new URL("../../../fixtures/sources", import.meta.url),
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

const INTERRUPTING_NOISE = [
  { name: "BOM", value: "\uFEFF" },
  { name: "Cc", value: "\u0007" },
  { name: "Cf", value: "\u200B" },
] as const;
const WHITESPACE_SEPARATING_NOISE = [
  { name: "BOM U+FEFF", value: "\uFEFF" },
  { name: "Cc lower boundary U+0000", value: "\u0000" },
  { name: "Cc representative U+0007", value: "\u0007" },
  { name: "Cc C0 upper boundary U+001F", value: "\u001F" },
  { name: "Cc C1 lower boundary U+007F", value: "\u007F" },
  { name: "Cc upper boundary U+009F", value: "\u009F" },
  { name: "Cf BMP boundary U+00AD", value: "\u00AD" },
  { name: "Cf representative U+200B", value: "\u200B" },
  { name: "Cf range boundary U+206F", value: "\u206F" },
  { name: "Cf supplementary U+E0001", value: "\u{E0001}" },
] as const;

function block(
  kind: ExtractedBlock["kind"],
  text: string,
  links: ExtractedBlock["links"] = [],
): ExtractedBlock {
  return { kind, level: null, text, links };
}

describe("normalizeExtractedText", () => {
  it.each(WHITESPACE_SEPARATING_NOISE)(
    "collapses horizontal whitespace exposed by removing $name in one pass",
    ({ value }) => {
      const normalized = normalizeExtractedText(`El\t${value}\tplazo`);

      expect(normalized).toBe("El plazo");
      expect(normalizeExtractedText(normalized)).toBe(normalized);
    },
  );

  it.each(INTERRUPTING_NOISE)(
    "is final-NFC and idempotent after removing $name noise from decomposed accents",
    ({ value }) => {
      const input = `a${value}\u0301`.repeat(10);

      const normalized = normalizeExtractedText(input);

      expect(normalized).toBe("á".repeat(10));
      expect(normalized).toBe(normalized.normalize("NFC"));
      expect(normalizeExtractedText(normalized)).toBe(normalized);
    },
  );

  it("is idempotent for ordinary Spanish text and Unicode line structure", () => {
    const input =
      "  MATRÍCULA\u0085Informacio\u0301n\tacadémica.\u2028Continúa.\u2029Segundo párrafo.  ";
    const expected =
      "MATRÍCULA\nInformación académica.\nContinúa.\n\nSegundo párrafo.";

    const normalized = normalizeExtractedText(input);

    expect(normalized).toBe(expected);
    expect(normalizeExtractedText(normalized)).toBe(expected);
  });

  it.each([
    {
      name: "a Spanish heading, CRLF, decomposed accents, and mixed noise",
      input:
        "  MATRÍCULA\t\u0007\t2026  \r\nInformacio\uFEFF\u0301n\t\u200B\tacadémica.  ",
      expected: "MATRÍCULA 2026\nInformación académica.",
    },
    {
      name: "NEL, LS, PS, control boundaries, and format noise",
      input:
        "DOCUMENTACIÓN\u0085El\t\u007F\tplazo\u2028continu\u2060\u0301a.\u2029Segundo\t\u00AD\tpárrafo.",
      expected: "DOCUMENTACIÓN\nEl plazo\ncontinúa.\n\nSegundo párrafo.",
    },
    {
      name: "paragraph CRLF, supplementary format noise, and a C1 boundary",
      input: "BECAS\r\n\r\nRevisio\u{E0001}\u0301n\t\u009F\tfinal.",
      expected: "BECAS\n\nRevisión final.",
    },
    {
      name: "ordinary canonical Spanish headings and paragraph structure",
      input: "ADMISIÓN\nEl plazo continúa.\n\nSegundo párrafo.",
      expected: "ADMISIÓN\nEl plazo continúa.\n\nSegundo párrafo.",
    },
  ])("is a fixed point for $name", ({ input, expected }) => {
    const normalized = normalizeExtractedText(input);

    expect(normalized).toBe(expected);
    expect(normalized).toBe(normalized.normalize("NFC"));
    expect(normalizeExtractedText(normalized)).toBe(expected);
  });
});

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
