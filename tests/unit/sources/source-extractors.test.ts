import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractorFor } from "../../../src/sources/extractors.js";
import type {
  ExtractedBlock,
  FixtureSource,
} from "../../../src/sources/sources.types.js";

const SOURCES_DIR = fileURLToPath(
  new URL("../../../fixtures/sources", import.meta.url),
);
const manifest = JSON.parse(
  readFileSync(join(SOURCES_DIR, "manifest.json"), "utf-8"),
) as FixtureSource[];

function extract(key: string) {
  const source = manifest.find((entry) => entry.key === key);
  if (!source) throw new Error(`Unknown fixture ${key}`);
  const html = readFileSync(join(SOURCES_DIR, `${key}.html`), "utf-8");
  return extractorFor(source.kind).extract(html, new URL(source.url));
}

const headings = (blocks: ExtractedBlock[]) =>
  blocks.filter((block) => block.kind === "heading").map((b) => b.text);

describe("google sites extractor", () => {
  it("keeps only main content", () => {
    for (const entry of manifest.filter((e) => e.kind === "google_sites")) {
      const { blocks } = extract(entry.key);
      expect(blocks.length).toBeGreaterThan(0);
      for (const block of blocks) {
        for (const noise of [
          "Report abuse",
          "Page details",
          "Got it",
          "Embedded Files",
          "cookies from Google",
        ]) {
          expect(block.text).not.toContain(noise);
        }
      }
    }
  });

  it("headings are heading blocks", () => {
    const found = headings(extract("matricula-ciclos").blocks);
    expect(found).toContain("¿A quién va dirigido?");
    for (const n of [1, 2, 3, 4]) {
      expect(found.some((text) => text.startsWith(`Paso ${n}`))).toBe(true);
    }
  });

  it("links keep their href", () => {
    const { blocks } = extract("matricula-ciclos");
    const urls = blocks.flatMap((block) => block.links.map((l) => l.url));
    expect(urls.some((url) => url.startsWith("https://forms.gle/"))).toBe(true);
    expect(urls.some((url) => url.startsWith("#") || url.includes("#h."))).toBe(
      false,
    );
  });

  it("images become image blocks", () => {
    const { blocks } = extract("curso-videojuegos");
    const index = blocks.findIndex(
      (block) =>
        block.kind === "heading" && block.text === "Fechas importantes",
    );
    expect(index).toBeGreaterThanOrEqual(0);
    const images = blocks
      .slice(index)
      .filter((block) => block.kind === "image");
    expect(images.length).toBeGreaterThanOrEqual(2);
  });
});

describe("google doc extractor", () => {
  it("numbered section titles become headings", () => {
    const found = headings(extract("convalidaciones").blocks);
    for (const title of [
      "1. Convalidaciones con estudios universitarios",
      "2. Convalidación con Certificados de Profesionalidad",
      "3. Convalidaciones entre módulos de FP",
    ]) {
      expect(found.some((text) => text.startsWith(title))).toBe(true);
    }
  });

  it("link text and following heading are separate blocks", () => {
    const { blocks } = extract("convalidaciones");
    expect(blocks.some((b) => b.text.includes("26-27.pdfDocumentación"))).toBe(
      false,
    );
  });

  it("unwraps google redirect links to the real URL", () => {
    const urls = extract("convalidaciones").blocks.flatMap((b) =>
      b.links.map((l) => l.url),
    );
    expect(urls.some((url) => url.startsWith("https://forms.gle/"))).toBe(true);
    expect(urls.some((url) => url.includes("google.com/url"))).toBe(false);
  });

  it("drops the repeated footer", () => {
    const { blocks } = extract("convalidaciones");
    for (const block of blocks) {
      expect(block.text).not.toContain("www.ieselrincon.org");
      expect(block.text).not.toContain("Telfs");
    }
  });
});

describe("extractor edge cases", () => {
  const pageUrl = new URL("https://example.org/page");

  it("keeps each adjacent link in the block that contains its text", () => {
    const html =
      '<html><body><section><p><a href="https://a.example/">Foo</a><a href="https://b.example/">Bar</a></p></section></body></html>';
    const { blocks } = extractorFor("google_sites").extract(html, pageUrl);
    for (const block of blocks) {
      for (const link of block.links) {
        expect(block.text).toContain(link.text);
      }
    }
    expect(blocks.flatMap((b) => b.links)).toHaveLength(2);
  });

  it("keeps real content in the first and last divs of a headerless doc", () => {
    const html =
      "<html><body><div><h1>Intro</h1><p>Texto inicial</p></div><p>Medio</p><p>Más</p><div><h2>Final</h2><p>Texto final</p></div></body></html>";
    const { blocks } = extractorFor("google_doc").extract(html, pageUrl);
    const texts = blocks.map((b) => b.text);
    expect(texts).toEqual([
      "Intro",
      "Texto inicial",
      "Medio",
      "Más",
      "Final",
      "Texto final",
    ]);
  });
});
