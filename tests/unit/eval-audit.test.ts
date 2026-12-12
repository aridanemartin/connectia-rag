import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  auditFixtures,
  fetchProductionUrls,
} from "../../scripts/evaluation/audit.js";
import {
  loadFixtureManifest,
  SNAPSHOT_DIR,
} from "../../scripts/evaluation/corpus.js";
import { loadSnapshot } from "../../scripts/evaluation/snapshot.js";
import { SafeFetcher } from "../../src/sources/safe-fetcher.js";
import type { FixtureSource } from "../../src/sources/sources.types.js";
import { startFixtureSourceServer } from "../support/fixture-source-server.js";
import type { FixtureSourceServer } from "../support/fixture-source-server.types.js";

const manifest = loadFixtureManifest();
const snapshot = loadSnapshot(SNAPSHOT_DIR).manifest;
const recordedAt = new Date(snapshot.recordedAt);

let server: FixtureSourceServer;
let fetcher: SafeFetcher;

beforeEach(async () => {
  server = await startFixtureSourceServer();
  fetcher = new SafeFetcher({
    allowedHosts: ["127.0.0.1"],
    timeoutMs: 5_000,
    maxBytes: 5_000_000,
    allowLocalHttp: true,
  });
});

afterEach(async () => {
  await server.close();
});

function audit(
  overrides: Partial<Parameters<typeof auditFixtures>[0]> = {},
): ReturnType<typeof auditFixtures> {
  return auditFixtures({
    manifest,
    snapshot,
    fetchPage: (source: FixtureSource) =>
      fetcher.fetch(new URL(server.urlFor(source.key))),
    listProductionUrls: null,
    now: recordedAt,
    ...overrides,
  });
}

describe("eval:audit", () => {
  it("reports no drift when production serves the recorded pages", async () => {
    const report = await audit();
    expect(report.changed).toEqual([]);
    expect(report.missing).toEqual([]);
    expect(report.manifestSources).toBe(manifest.length);
    expect(report.productionSources).toBeNull();
  });

  it("detects a changed page", async () => {
    server.setResponse("curso-python", {
      status: 200,
      body: "<html><body><h1>Python</h1><p>Contenido nuevo.</p></body></html>",
    });
    const report = await audit();
    expect(report.changed).toEqual(["curso-python"]);
    expect(report.missing).toEqual([]);
  });

  it("ignores the bank account the fixture recorder anonymizes", async () => {
    const html = readFileSync(
      new URL("../../fixtures/sources/matricula-ciclos.html", import.meta.url),
      "utf8",
    ).replaceAll(
      "ES00 0000 0000 0000 0000 0000",
      "ES12 3456 7890 1234 5678 9012",
    );
    server.setResponse("matricula-ciclos", { status: 200, body: html });
    const report = await audit();
    expect(report.changed).toEqual([]);
  });

  it("detects a 404", async () => {
    server.setResponse("convalidaciones", { status: 404 });
    const report = await audit();
    expect(report.missing).toEqual(["convalidaciones"]);
    expect(
      report.sources.find((source) => source.key === "convalidaciones")?.detail,
    ).toMatch(/not_found|404/);
  });

  it("detects a source added to production only", async () => {
    const extra = "https://sites.google.com/ieselrincon.es/nueva-fuente/inicio";
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(String(input)).toBe("https://admin.example/api/v1/admin/sources");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer admin-token",
      );
      return Response.json([
        ...manifest.map((source) => ({ url: source.url })),
        { url: extra },
      ]);
    };
    const report = await audit({
      listProductionUrls: () =>
        fetchProductionUrls("https://admin.example/", "admin-token", fetchImpl),
    });
    expect(report.addedInProduction).toEqual([extra]);
    expect(report.productionSources).toBe(manifest.length + 1);
  });

  it("reports age in days", async () => {
    const now = new Date(recordedAt.getTime() + 10.5 * 24 * 60 * 60 * 1000);
    const report = await audit({ now });
    expect(report.recordedAt).toBe(snapshot.recordedAt);
    expect(report.ageDays).toBe(10);
  });
});
