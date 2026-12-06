import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SectionChunkInput } from "../../../src/documents/document.types.js";
import { SectionChunker } from "../../../src/documents/section-chunker.js";
import { extractorFor } from "../../../src/sources/extractors.js";
import type { ExtractedBlock } from "../../../src/sources/sources.types.js";

const heading = (text: string, level = 1): ExtractedBlock => ({
  kind: "heading",
  level,
  text,
  links: [],
});
const para = (
  text: string,
  links: ExtractedBlock["links"] = [],
): ExtractedBlock => ({
  kind: "paragraph",
  level: null,
  text,
  links,
});
const item = (text: string): ExtractedBlock => ({
  kind: "list_item",
  level: null,
  text,
  links: [],
});
const image = (text = ""): ExtractedBlock => ({
  kind: "image",
  level: null,
  text,
  links: [],
});

function run(blocks: ExtractedBlock[], title = "Doc") {
  const input: SectionChunkInput = {
    documentId: "doc-1",
    versionId: "ver-1",
    documentTitle: title,
    academicYear: "2025-2026",
    contentHash: "hash",
    document: { title, blocks },
  };
  return new SectionChunker().split(input);
}

const x = (n: number, c = "a") => c.repeat(n);

describe("SectionChunker", () => {
  it("one chunk per section", () => {
    const r = run([
      heading("A"),
      para(x(400)),
      heading("B"),
      para(x(400, "b")),
    ]);
    expect(r.chunks.map((c) => c.section)).toEqual(["A", "B"]);
    expect(r.sectionCount).toBe(2);
    expect(r.chunks.map((c) => c.chunkIndex)).toEqual([0, 1]);
    expect(r.chunks[0]?.embeddingText).toBe(`Doc › A\n\n${x(400)}`);
    expect(r.chunks[0]?.contentHash).toBe("hash");
  });

  it("nested headings build sectionPath", () => {
    const r = run([
      heading("Matrícula", 1),
      heading("Paso 1", 2),
      para(x(300)),
    ]);
    expect(r.chunks).toHaveLength(1);
    expect(r.chunks[0]?.sectionPath).toEqual(["Matrícula", "Paso 1"]);
    expect(r.chunks[0]?.section).toBe("Paso 1");
  });

  it("text before first heading uses document title as section", () => {
    const r = run([para(x(300)), heading("A"), para(x(300))], "Mi título");
    expect(r.chunks[0]?.section).toBe("Mi título");
    expect(r.chunks[0]?.sectionPath).toEqual([]);
    expect(r.chunks).toHaveLength(2);
  });

  it("long section splits only at block boundaries with one-block overlap", () => {
    const blocks = Array.from({ length: 10 }, (_, i) =>
      item(`${i}`.repeat(300)),
    );
    const r = run([heading("Largo"), ...blocks]);
    expect(r.chunks.length).toBeGreaterThanOrEqual(2);
    const lines = r.chunks.map((c) => c.text.split("\n"));
    for (const [i, c] of r.chunks.entries()) {
      expect(c.text.length).toBeLessThanOrEqual(1500);
      for (const line of lines[i] ?? []) expect(line).toHaveLength(300);
    }
    for (let i = 0; i < lines.length - 1; i++) {
      expect(lines[i]?.at(-1)).toBe(lines[i + 1]?.[0]);
    }
    expect(lines.at(-1)?.at(-1)).toBe("9".repeat(300));
  });

  it("never exceeds the limit because of overlap with mixed block sizes", () => {
    const sizes = [200, 200, 1400, 200];
    const blocks = sizes.map((n, i) => para(String(i).repeat(n)));
    const r = run([heading("Mixto"), ...blocks]);
    for (const c of r.chunks) expect(c.text.length).toBeLessThanOrEqual(1500);
    for (const [i, n] of sizes.entries()) {
      expect(r.chunks.some((c) => c.text.includes(String(i).repeat(n)))).toBe(
        true,
      );
    }
  });

  it("keeps a link of an overlap block in both chunks containing it", () => {
    const link = { text: "solape", url: "https://overlap.example/" };
    const blocks = [
      ...[0, 1, 2].map((i) => item(String(i).repeat(300))),
      para("3".repeat(300), [link]),
      ...[4, 5, 6, 7].map((i) => item(String(i).repeat(300))),
    ];
    const r = run([heading("Solape"), ...blocks]);
    const holders = r.chunks.filter((c) => c.text.includes("3".repeat(300)));
    expect(holders.length).toBe(2);
    for (const c of holders) expect(c.links).toEqual([link]);
  });

  it("keeps a single oversized block whole", () => {
    const r = run([heading("Gigante"), para(x(2000))]);
    expect(r.chunks).toHaveLength(1);
    expect(r.chunks[0]?.text).toHaveLength(2000);
  });

  it("short section merges with next sibling", () => {
    const r = run([
      heading("Matrícula", 1),
      heading("Paso 3", 2),
      para(x(80, "c")),
      heading("Paso 4", 2),
      para(x(400, "d")),
    ]);
    expect(r.chunks).toHaveLength(1);
    expect(r.chunks[0]?.section).toBe("Paso 3 · Paso 4");
    expect(r.chunks[0]?.text).toContain(x(80, "c"));
    expect(r.chunks[0]?.text).toContain(x(400, "d"));
    expect(r.chunks[0]?.sectionPath).toEqual(["Matrícula", "Paso 3 · Paso 4"]);
  });

  it("short last section merges with previous", () => {
    const r = run([
      heading("Paso 3", 2),
      para(x(400, "c")),
      heading("Paso 4", 2),
      para(x(80, "d")),
    ]);
    expect(r.chunks).toHaveLength(1);
    expect(r.chunks[0]?.section).toBe("Paso 3 · Paso 4");
  });

  it("does not merge across different parents", () => {
    const r = run([
      heading("P1", 1),
      heading("Hijo", 2),
      para(x(80)),
      heading("P2", 1),
      heading("Otro", 2),
      para(x(400, "z")),
    ]);
    expect(r.chunks.map((c) => c.section)).toEqual(["Hijo", "Otro"]);
  });

  it("links belong to the chunk whose text contains them", () => {
    const a = { text: "uno", url: "https://a.example/" };
    const b = { text: "dos", url: "https://b.example/" };
    const r = run([
      heading("A"),
      para(x(300), [a]),
      heading("B"),
      para(x(300, "b"), [b]),
    ]);
    expect(r.chunks[0]?.links).toEqual([a]);
    expect(r.chunks[1]?.links).toEqual([b]);
  });

  it("bare urls in text become links", () => {
    const r = run([
      heading("A"),
      para(`Más info: https://fpvideojuegos.ieselrincon.es ${x(200)}`),
    ]);
    expect(r.chunks[0]?.text.startsWith("Más info: [enlace] ")).toBe(true);
    expect(r.chunks[0]?.links.map((l) => l.url)).toEqual([
      "https://fpvideojuegos.ieselrincon.es",
    ]);
  });

  it("strips trailing punctuation from bare urls", () => {
    const r = run([heading("A"), para(`Ver (https://x.example/a). ${x(200)}`)]);
    expect(r.chunks[0]?.text.startsWith("Ver ([enlace]). ")).toBe(true);
    expect(r.chunks[0]?.links[0]?.url).toBe("https://x.example/a");
  });

  it("image-only section warns", () => {
    const r = run([
      heading("Fechas importantes"),
      image(),
      image(),
      heading("B"),
      para(x(300)),
    ]);
    expect(r.warnings).toEqual([
      expect.objectContaining({
        code: "IMAGE_ONLY_SECTION",
        section: "Fechas importantes",
      }),
    ]);
    expect(r.chunks.map((c) => c.section)).toEqual(["B"]);

    const withAlt = run([
      heading("Fechas importantes"),
      image("Calendario: 3 de julio"),
    ]);
    expect(withAlt.warnings).toEqual([]);
    expect(withAlt.chunks[0]?.text).toContain("Calendario: 3 de julio");
  });

  it("no headings warns NO_SECTIONS", () => {
    const r = run([para(x(300))]);
    expect(r.sectionCount).toBe(0);
    expect(r.chunks).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toEqual(["NO_SECTIONS"]);
    expect(r.warnings[0]?.section).toBeNull();
  });

  it("real fixture smoke", () => {
    const html = readFileSync(
      fileURLToPath(
        new URL(
          "../../../fixtures/sources/curso-ciberseguridad.html",
          import.meta.url,
        ),
      ),
      "utf-8",
    );
    const document = extractorFor("google_sites").extract(
      html,
      new URL("https://sites.google.com/ieselrincon.es/ciberseguridad/inicio"),
    );
    const r = new SectionChunker().split({
      documentId: "d",
      versionId: "v",
      documentTitle: document.title,
      academicYear: "2025-2026",
      contentHash: "h",
      document,
    });
    expect(r.chunks.length).toBeGreaterThanOrEqual(3);
    expect(r.chunks.length).toBeLessThanOrEqual(20);
    for (const c of r.chunks) expect(c.section.length).toBeGreaterThan(0);
  });
});
