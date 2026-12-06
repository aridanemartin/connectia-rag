import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FixtureSource } from "../../../src/sources/sources.types.js";
import { startFixtureSourceServer } from "../../support/fixture-source-server.js";
import type { FixtureSourceServer } from "../../support/fixture-source-server.types.js";

const SOURCES_DIR = fileURLToPath(
  new URL("../../../fixtures/sources", import.meta.url),
);
const EXPECTED_KEYS = [
  "matricula-ciclos",
  "matricula-eso-bachillerato",
  "matricula-ib",
  "curso-videojuegos",
  "curso-python",
  "curso-ciberseguridad",
  "curso-ia-big-data",
  "convalidaciones",
];

async function readManifest(): Promise<FixtureSource[]> {
  return JSON.parse(
    await readFile(join(SOURCES_DIR, "manifest.json"), "utf-8"),
  ) as FixtureSource[];
}

describe("recorded fixture sources", () => {
  it("manifest has the 8 real sources", async () => {
    const manifest = await readManifest();
    expect(manifest.map((s) => s.key)).toEqual(EXPECTED_KEYS);
    for (const source of manifest) {
      expect(source.academicYear).toBe("2026-2027");
      const { size } = await stat(join(SOURCES_DIR, `${source.key}.html`));
      expect(size, source.key).toBeGreaterThan(1024);
    }
  });

  it("convalidaciones is a google_doc and every source is for guest", async () => {
    const manifest = await readManifest();
    const source = manifest.find((s) => s.key === "convalidaciones");
    expect(source?.kind).toBe("google_doc");
    expect(source?.audience).toBe("guest");
    for (const other of manifest.filter((s) => s.key !== "convalidaciones")) {
      expect(other.kind).toBe("google_sites");
      expect(other.audience).toBe("guest");
    }
  });

  it("no recorded page contains an IBAN other than the anonymized one", async () => {
    for (const key of EXPECTED_KEYS) {
      const html = await readFile(join(SOURCES_DIR, `${key}.html`), "utf-8");
      const ibans = html.match(/\bES\d{2}(?:[\s\u00a0-]?\d{4}){5}\b/g) ?? [];
      for (const iban of ibans) {
        expect(iban, key).toBe("ES00 0000 0000 0000 0000 0000");
      }
    }
    const ciclos = await readFile(
      join(SOURCES_DIR, "matricula-ciclos.html"),
      "utf-8",
    );
    expect(ciclos).toContain("ES00 0000 0000 0000 0000 0000");
  });

  describe("fixture server", () => {
    let server: FixtureSourceServer;
    beforeAll(async () => {
      server = await startFixtureSourceServer();
    });
    afterAll(async () => {
      await server.close();
    });

    it("serves each key with text/html", async () => {
      for (const key of EXPECTED_KEYS) {
        const response = await fetch(server.urlFor(key));
        expect(response.status, key).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        expect((await response.text()).length).toBeGreaterThan(1024);
      }
    });

    it("answers 404 for unknown keys", async () => {
      const response = await fetch(server.urlFor("no-existe"));
      expect(response.status).toBe(404);
    });
  });
});
