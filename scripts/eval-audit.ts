/**
 * Audits the evaluation fixtures against production: re-fetches every
 * fixture Source from its real URL and compares its content hash with the
 * recorded one, and, when ADMIN_BASE_URL and ADMIN_AUTH_TOKEN are set,
 * compares the production Source inventory with the fixture manifest.
 *
 *   npm run eval:audit              # readable ✔/✖ report, always exits 0
 *   npm run eval:audit -- --json    # the AuditReport as JSON
 *   npm run eval:audit -- --check   # exits 1 when there is any drift
 *
 * Drift is resolved by hand: update fixtures/sources/manifest.json, run
 * `npm run fixtures:record` and `npm run fixtures:record-eval-vectors`, and
 * review the reference questions that touch the affected Sources.
 */

import { fileURLToPath } from "node:url";
import { SafeFetcher } from "../src/sources/safe-fetcher.js";
import { toFetchUrl } from "../src/sources/source-url.js";
import {
  auditFixtures,
  fetchProductionUrls,
  formatAudit,
  hasDrift,
} from "./evaluation/audit.js";
import { loadFixtureManifest, SNAPSHOT_DIR } from "./evaluation/corpus.js";
import { evalConfig } from "./evaluation/models.js";
import { loadSnapshot } from "./evaluation/snapshot.js";

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const config = evalConfig();
  const fetcher = new SafeFetcher({
    allowedHosts: config.SOURCE_ALLOWED_HOSTS,
    timeoutMs: config.SOURCE_FETCH_TIMEOUT_MS,
    maxBytes: config.SOURCE_MAX_BYTES,
    allowLocalHttp: false,
  });
  const adminBaseUrl = process.env.ADMIN_BASE_URL;
  const adminToken = process.env.ADMIN_AUTH_TOKEN;

  const report = await auditFixtures({
    manifest: loadFixtureManifest(),
    snapshot: loadSnapshot(SNAPSHOT_DIR).manifest,
    fetchPage: (source) => fetcher.fetch(toFetchUrl(new URL(source.url))),
    listProductionUrls:
      adminBaseUrl && adminToken
        ? () => fetchProductionUrls(adminBaseUrl, adminToken)
        : null,
    now: new Date(),
  });

  console.log(
    args.has("--json") ? JSON.stringify(report, null, 2) : formatAudit(report),
  );
  if (args.has("--check") && hasDrift(report)) {
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
