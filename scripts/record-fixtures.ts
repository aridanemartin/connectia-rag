import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FixtureSource } from "../src/sources/sources.types.js";

const SOURCES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "sources",
);
const ANONYMIZED_IBAN = "ES00 0000 0000 0000 0000 0000";
const IBAN_PATTERN = /\bES\d{2}(?:[\s -]?\d{4}){5}\b/g;

/** Google Docs are recorded through their HTML export endpoint. */
export function recordingUrl(source: FixtureSource): string {
  if (source.kind !== "google_doc") return source.url;
  const id = /\/document\/d\/([^/]+)/.exec(source.url)?.[1];
  if (!id)
    throw new Error(`No se pudo extraer el id del documento: ${source.url}`);
  return `https://docs.google.com/document/d/${id}/export?format=html`;
}

/** Replaces any IBAN-like bank account number with a fictional one. */
export function anonymizeBankAccount(html: string): string {
  return html.replace(IBAN_PATTERN, ANONYMIZED_IBAN);
}

async function record(source: FixtureSource): Promise<void> {
  const response = await fetch(recordingUrl(source), { redirect: "follow" });
  if (!response.ok) {
    throw new Error(
      `${source.key}: HTTP ${response.status} en ${response.url}`,
    );
  }
  let html = await response.text();
  if (source.key === "matricula-ciclos") html = anonymizeBankAccount(html);
  await writeFile(join(SOURCES_DIR, `${source.key}.html`), html, "utf-8");
  console.log(`${source.key}: ${html.length} bytes`);
}

async function main(): Promise<void> {
  const sources = JSON.parse(
    await readFile(join(SOURCES_DIR, "manifest.json"), "utf-8"),
  ) as FixtureSource[];
  await mkdir(SOURCES_DIR, { recursive: true });
  for (const source of sources) await record(source);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
