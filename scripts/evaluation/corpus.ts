import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SectionChunker } from "../../src/documents/section-chunker.js";
import { contentHashOf } from "../../src/sources/content-hash.js";
import { extractorFor } from "../../src/sources/extractors.js";
import { toFetchUrl } from "../../src/sources/source-url.js";
import type {
  ExtractedDocument,
  FixtureSource,
} from "../../src/sources/sources.types.js";
import type {
  ChunkedFixture,
  EvaluationQuestionsFile,
} from "./evaluation.types.js";
import { documentIdFor, versionIdFor } from "./snapshot.js";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const SOURCES_DIR = join(REPO_ROOT, "fixtures", "sources");
export const SOURCES_MANIFEST = join(SOURCES_DIR, "manifest.json");
export const QUESTIONS_FILE = join(
  REPO_ROOT,
  "fixtures",
  "evaluations",
  "questions.json",
);
export const SNAPSHOT_DIR = join(
  REPO_ROOT,
  "fixtures",
  "evaluations",
  "embeddings",
);
export const RECORD_COMMAND = "npm run fixtures:record-eval-vectors";

const chunker = new SectionChunker();

export function loadFixtureManifest(): FixtureSource[] {
  return JSON.parse(readFileSync(SOURCES_MANIFEST, "utf8")) as FixtureSource[];
}

export function loadQuestions(): EvaluationQuestionsFile {
  return JSON.parse(
    readFileSync(QUESTIONS_FILE, "utf8"),
  ) as EvaluationQuestionsFile;
}

/** sha256 (hex) of the reference set file, as stored in report identities. */
export function questionsFileHash(): string {
  return createHash("sha256")
    .update(readFileSync(QUESTIONS_FILE))
    .digest("hex");
}

export function embeddingTextHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Extracts a Source page the way SourceCheckService does, reading links
 * relative to the URL production fetches.
 */
export function extractSource(
  source: FixtureSource,
  html: string,
): ExtractedDocument {
  return extractorFor(source.kind).extract(
    html,
    toFetchUrl(new URL(source.url)),
  );
}

/**
 * Chunks a fixture Source exactly as the IndexingWorker would: same
 * extractor, content hash and SectionChunker, with the manifest title as the
 * document title and reproducible synthetic ids.
 *
 * @param html page to chunk; defaults to the recorded fixtures/sources/<key>.html.
 */
export function chunkFixture(
  source: FixtureSource,
  html = readFileSync(join(SOURCES_DIR, `${source.key}.html`), "utf8"),
): ChunkedFixture {
  const document = extractSource(source, html);
  const contentHash = contentHashOf(document);
  const { chunks } = chunker.split({
    documentId: documentIdFor(source.key),
    versionId: versionIdFor(source.key),
    documentTitle: source.title,
    academicYear: source.academicYear,
    contentHash,
    document,
  });
  return { contentHash, chunks };
}
