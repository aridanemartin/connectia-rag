import { isRecord } from "../../src/shared/guards.js";
import { contentHashOf } from "../../src/sources/content-hash.js";
import { anonymizeBankAccount } from "../record-fixtures.js";
import { extractSource } from "./corpus.js";
import type {
  AuditInput,
  AuditReport,
  AuditSourceResult,
} from "./evaluation.types.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Compares every fixture Source with what its URL serves now (same extractor
 * and content hash as a Comprobación) and, when given, the production Source
 * inventory with the fixture manifest. Never throws for a single Source.
 */
export async function auditFixtures(input: AuditInput): Promise<AuditReport> {
  const recorded = new Map(
    input.snapshot.sources.map((source) => [source.key, source.contentHash]),
  );
  const sources: AuditSourceResult[] = [];
  for (const source of input.manifest) {
    const base = { key: source.key, url: source.url };
    try {
      const outcome = await input.fetchPage(source);
      if (outcome.kind !== "ok") {
        sources.push({
          ...base,
          status: "unreachable",
          detail: `${outcome.kind}: ${outcome.reason}`,
        });
        continue;
      }
      // Fixtures are recorded with bank accounts anonymized; do the same here
      // so an IBAN alone is never reported as drift.
      const hash = contentHashOf(
        extractSource(source, anonymizeBankAccount(outcome.html)),
      );
      const expected = recorded.get(source.key);
      sources.push(
        hash === expected
          ? { ...base, status: "unchanged", detail: null }
          : {
              ...base,
              status: "changed",
              detail: expected
                ? "el contenido difiere de la fixture grabada"
                : "la Fuente no está en la instantánea",
            },
      );
    } catch (error) {
      sources.push({
        ...base,
        status: "unreachable",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let productionSources: number | null = null;
  let addedInProduction: string[] = [];
  if (input.listProductionUrls) {
    const urls = await input.listProductionUrls();
    const known = new Set(input.manifest.map((source) => source.url));
    productionSources = urls.length;
    addedInProduction = urls.filter((url) => !known.has(url)).sort();
  }

  return {
    manifestSources: input.manifest.length,
    productionSources,
    changed: sources
      .filter((source) => source.status === "changed")
      .map((source) => source.key),
    missing: sources
      .filter((source) => source.status === "unreachable")
      .map((source) => source.key),
    addedInProduction,
    recordedAt: input.snapshot.recordedAt,
    ageDays: Math.floor(
      (input.now.getTime() - new Date(input.snapshot.recordedAt).getTime()) /
        DAY_MS,
    ),
    sources,
  };
}

/** Source URLs registered in production, read from the Admin API. */
export async function fetchProductionUrls(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const response = await fetchImpl(
    `${baseUrl.replace(/\/$/, "")}/api/v1/admin/sources`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (!response.ok) {
    throw new Error(`Admin API respondió ${response.status}.`);
  }
  const body: unknown = await response.json();
  if (!Array.isArray(body)) {
    throw new Error("Admin API no devolvió una lista de Fuentes.");
  }
  return body.flatMap((source) =>
    isRecord(source) && typeof source.url === "string" ? [source.url] : [],
  );
}

/** True when the report shows any drift worth re-recording for. */
export function hasDrift(report: AuditReport): boolean {
  return (
    report.changed.length > 0 ||
    report.missing.length > 0 ||
    report.addedInProduction.length > 0
  );
}

/** Human-readable summary: one ✔/✖ line per Source plus the inventory. */
export function formatAudit(report: AuditReport): string {
  const lines = report.sources.map((source) =>
    source.status === "unchanged"
      ? `✔ ${source.key}`
      : `✖ ${source.key}: ${source.status}${source.detail ? ` (${source.detail})` : ""}`,
  );
  if (report.productionSources !== null) {
    lines.push(
      `Producción: ${report.productionSources} Fuentes, fixtures: ${report.manifestSources}.`,
    );
    for (const url of report.addedInProduction) {
      lines.push(`✖ solo en producción: ${url}`);
    }
  } else {
    lines.push(
      "Inventario de producción no consultado (define ADMIN_BASE_URL y ADMIN_AUTH_TOKEN).",
    );
  }
  lines.push(
    `Instantánea grabada el ${report.recordedAt} (hace ${report.ageDays} días).`,
  );
  return lines.join("\n");
}
