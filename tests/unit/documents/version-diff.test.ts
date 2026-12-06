import { describe, expect, it } from "vitest";
import { buildVersionDiff } from "../../../src/documents/version-diff.js";
import type { ChunkPayload } from "../../../src/infra/vector-store/vector-store.types.js";

function chunk(
  section: string,
  chunkIndex: number,
  text: string,
  links: ChunkPayload["links"] = [],
): ChunkPayload {
  return {
    documentId: "document",
    versionId: "version",
    documentTitle: "Matrícula",
    academicYear: "2026-2027",
    sectionPath: [section],
    section,
    chunkIndex,
    contentHash: "hash",
    text,
    links,
  };
}

describe("buildVersionDiff", () => {
  it("reports every chunk as added when there is no active Versión", () => {
    const diff = buildVersionDiff(
      [],
      [chunk("Plazos", 0, "Del 1 al 15")],
      null,
    );

    expect(diff.againstVersionId).toBeNull();
    expect(diff.added.map((view) => view.text)).toEqual(["Del 1 al 15"]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed).toEqual([]);
    expect(diff.unchangedCount).toBe(0);
  });

  it("classifies chunks by section as unchanged, changed, added or removed", () => {
    const active = [
      chunk("Plazos", 0, "Del 1 al 15"),
      chunk("Plazos", 1, "Lista provisional"),
      chunk("Requisitos", 0, "DNI"),
    ];
    const target = [
      chunk("Plazos", 0, "Del 1 al 15"),
      chunk("Plazos", 1, "Lista definitiva"),
      chunk("Becas", 0, "Consulta la web"),
    ];

    const diff = buildVersionDiff(active, target, "active-version");

    expect(diff.againstVersionId).toBe("active-version");
    expect(diff.unchangedCount).toBe(1);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0]?.before.text).toBe("Lista provisional");
    expect(diff.changed[0]?.after.text).toBe("Lista definitiva");
    expect(diff.added.map((view) => view.section)).toEqual(["Becas"]);
    expect(diff.removed.map((view) => view.section)).toEqual(["Requisitos"]);
  });

  it("treats a chunk whose links changed as changed even if its text did not", () => {
    const before = chunk("Plazos", 0, "Solicitud", [
      { text: "formulario", url: "https://example.org/a" },
    ]);
    const after = chunk("Plazos", 0, "Solicitud", [
      { text: "formulario", url: "https://example.org/b" },
    ]);

    const diff = buildVersionDiff([before], [after], "active-version");

    expect(diff.changed).toHaveLength(1);
    expect(diff.unchangedCount).toBe(0);
  });
});
