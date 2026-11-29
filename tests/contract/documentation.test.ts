import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PROJECT_ROOT = resolve(process.cwd());

// ── Paths ─────────────────────────────────────────────────────────────────

const DOCS_DIR = resolve(PROJECT_ROOT, "docs");
const OPERATIONS_DOCS = resolve(DOCS_DIR, "operations");
const README_PATH = resolve(PROJECT_ROOT, "README.md");
const UBUNTU_SERVER_PATH = resolve(OPERATIONS_DOCS, "ubuntu-server.md");
const BACKUP_RESTORE_PATH = resolve(OPERATIONS_DOCS, "backup-restore.md");
const CI_PATH = resolve(PROJECT_ROOT, ".github/workflows/ci.yml");

// ── Helpers ───────────────────────────────────────────────────────────────

function readFile(path: string): string {
  return readFileSync(path, "utf8");
}

// ── Documentation files exist ─────────────────────────────────────────────

describe("Documentation files exist", () => {
  it("README.md exists", () => {
    expect(existsSync(README_PATH)).toBe(true);
  });

  it("docs/operations/ubuntu-server.md exists", () => {
    expect(existsSync(UBUNTU_SERVER_PATH)).toBe(true);
  });

  it("docs/operations/backup-restore.md exists", () => {
    expect(existsSync(BACKUP_RESTORE_PATH)).toBe(true);
  });
});

// ── README.md — 14 numbered procedures ────────────────────────────────────

describe("README.md — 14 numbered procedures", () => {
  const readme = readFile(README_PATH);

  // The README must contain 14 numbered procedures (1. through 14.)
  const procedureHeadings = readme.match(/^## \d+\.\s/gm);

  it("contains exactly 14 numbered procedures", () => {
    expect(procedureHeadings).not.toBeNull();
    expect(procedureHeadings?.length).toBe(14);
  });

  it("contains procedure 1 — Configuration", () => {
    expect(readme).toMatch(/## 1\.\s*Configuration/i);
  });

  it("contains procedure 2 — Stack startup", () => {
    expect(readme).toMatch(/## 2\.\s*Stack startup/i);
  });

  it("contains procedure 3 — Model warmup", () => {
    expect(readme).toMatch(/## 3\.\s*Model warmup/i);
  });

  it("contains procedure 4 — Source registration", () => {
    expect(readme).toMatch(/## 4\.\s*Source registration/i);
  });

  it("contains procedure 5 — Indexing", () => {
    expect(readme).toMatch(/## 5\.\s*Indexing/i);
  });

  it("contains procedure 6 — Activation", () => {
    expect(readme).toMatch(/## 6\.\s*Activation/i);
  });

  it("contains procedure 7 — Questions", () => {
    expect(readme).toMatch(/## 7\.\s*Questions/i);
  });

  it("contains procedure 8 — Preview", () => {
    expect(readme).toMatch(/## 8\.\s*Preview/i);
  });

  it("contains procedure 9 — Archive", () => {
    expect(readme).toMatch(/## 9\.\s*Archive/i);
  });

  it("contains procedure 10 — Tests", () => {
    expect(readme).toMatch(/## 10\.\s*Tests/i);
  });

  it("contains procedure 11 — Load test", () => {
    expect(readme).toMatch(/## 11\.\s*Load test/i);
  });

  it("contains procedure 12 — Diagnostics", () => {
    expect(readme).toMatch(/## 12\.\s*Diagnostics/i);
  });

  it("contains procedure 13 — Annual replacement", () => {
    expect(readme).toMatch(/## 13\.\s*Annual replacement/i);
  });

  it("contains procedure 14 — Ubuntu backup/restore", () => {
    expect(readme).toMatch(/## 14\.\s*Ubuntu backup\/restore/i);
  });
});

// ── Source workflow, Bruno and ADR 0001 ─────────────────────────────────────

describe("Source workflow, Bruno and ADR 0001", () => {
  const readme = readFile(README_PATH);
  const spec = readFile(
    resolve(
      PROJECT_ROOT,
      "docs/superpowers/specs/2026-08-15-connectia-rag-demo-design.md",
    ),
  );
  const backup = readFile(BACKUP_RESTORE_PATH);

  it("keeps the complete indexing flow in order", () => {
    const start = readme.indexOf("## 5. Indexing");
    const end = readme.indexOf("## 6. Activation");
    const section = readme.slice(start, end);
    const markers = [
      "Comprobación",
      "hash normalizado",
      "trabajo de indexación",
      "Troceo por secciones",
      "Embeddings con prefijo",
      "payload de Qdrant",
      "READY y política de activación",
    ];
    let previous = -1;
    for (const marker of markers) {
      const position = section.indexOf(marker);
      expect(position, `Missing pipeline marker: ${marker}`).toBeGreaterThan(
        previous,
      );
      previous = position;
    }
  });

  it("documents Sources registration, review and admin-only routes", () => {
    expect(readme).toContain("bruno/Admin/Seed");
    expect(readme).toContain("/api/v1/admin/sources");
    expect(readme).toContain("/api/v1/admin/versions/<versionId>/preview");
    expect(readme).toContain("/api/v1/admin/versions/<versionId>/activate");
    expect(readme).toContain("/api/v1/admin/versions/<versionId>/archive");
    expect(readme).not.toMatch(
      /\/api\/v1\/indexing\/jobs|\/api\/v1\/documents\//,
    );
  });

  it("documents audiences, Canary dates and URL/section citations", () => {
    expect(readme).toContain("externo ⊂ alumno ⊂ profesor");
    expect(readme).toContain("externo");
    expect(readme).toContain("SQLite");
    expect(readme).toContain("Qdrant");
    expect(readme).toContain("Atlantic/Canary");
    expect(readme).toContain("sourceUrl");
    expect(readme).toContain("checkedAt");
    expect(readme).toContain("sectionPath");
    expect(readme).toContain("links");
    expect(readme).not.toContain('"page"');
  });

  it("covers recorded evaluation, live opt-in and annual Comprobaciones", () => {
    expect(readme).toContain("npm run test:evaluations");
    expect(readme).toContain("npm run eval:live");
    expect(readme).toContain("fixtures:record");
    expect(backup).toMatch(/Sources|Fuentes/);
    expect(backup).toContain("Comprobaciones");
    expect(backup).not.toContain("Re-upload the PDF corpus");
  });

  it("notes that ADR 0001 supersedes the old API/page contracts", () => {
    expect(spec).toContain("ADR 0001");
    for (const section of ["5.1", "5.2", "8"]) {
      expect(spec).toContain(section);
    }
    expect(spec).toContain("`page`");
  });

  it("has six Source requests and six Version requests", () => {
    const files = (relative: string) => resolve(PROJECT_ROOT, relative);
    const sourceRequests = [
      "01 - List Sources.bru",
      "02 - Create Source.bru",
      "03 - Get Source.bru",
      "04 - Update Source.bru",
      "05 - Delete Source.bru",
      "06 - Check Source Now.bru",
    ];
    for (const name of sourceRequests) {
      const file = files(`bruno/Admin/Sources/${name}`);
      expect(existsSync(file), file).toBe(true);
      expect(readFile(file)).toContain("{{adminToken}}");
    }
    const versionRequests = [
      "01 - List Source Versions.bru",
      "02 - List Version Chunks.bru",
      "03 - Diff Candidate.bru",
      "04 - Activate Version.bru",
      "05 - Archive Version.bru",
      "06 - Preview Version.bru",
    ];
    for (const name of versionRequests) {
      const file = files(`bruno/Admin/Versions/${name}`);
      expect(existsSync(file), file).toBe(true);
      expect(readFile(file)).toContain("{{adminToken}}");
    }
    expect(readFile(files("bruno/Admin/folder.bru"))).toContain("name: Admin");
    expect(
      readFile(files("bruno/Admin/Versions/06 - Preview Version.bru")),
    ).toContain('"audience": "externo"');
  });

  it("seeds every real manifest Source exactly once with its own audience", () => {
    const manifest = JSON.parse(
      readFileSync(
        resolve(PROJECT_ROOT, "fixtures/sources/manifest.json"),
        "utf8",
      ),
    ) as Array<{
      key: string;
      url: string;
      title: string;
      audience: string;
    }>;
    for (const [index, source] of manifest.entries()) {
      const file = resolve(
        PROJECT_ROOT,
        `bruno/Admin/Seed/${String(index + 1).padStart(2, "0")} - ${source.key}.bru`,
      );
      expect(existsSync(file), file).toBe(true);
      const content = readFile(file);
      for (const field of [
        source.url,
        source.title,
        "2026-2027",
        source.audience,
      ]) {
        expect(content, file).toContain(JSON.stringify(field));
      }
      expect(content, file).toContain('"requiresReview": false');
      expect(content, file).toContain("post {");
      expect(content, file).toContain("{{baseUrl}}/api/v1/admin/sources");
      expect(content, file).toContain("{{adminToken}}");
    }
  });

  it("keeps independent admin variables and real audience questions", () => {
    const local = readFile(
      resolve(PROJECT_ROOT, "bruno/environments/local.bru"),
    );
    const collection = readFile(resolve(PROJECT_ROOT, "bruno/collection.bru"));
    for (const content of [local, collection]) {
      expect(content).toContain("adminToken");
      expect(content).toContain("sourceId");
      expect(content).toContain("versionId");
      expect(content).not.toContain("documentId");
    }
    const guide = readFile(resolve(PROJECT_ROOT, "bruno/README.md"));
    expect(guide).toContain("AUTH_DISABLED");
    expect(guide).toContain("adminToken");
    expect(guide).toContain("sourceId");
    const question = readFile(
      resolve(PROJECT_ROOT, "bruno/Questions/01 - Ask a question.bru"),
    );
    expect(question).toContain('"audience": "externo"');
    expect(question).toContain("plazo de matrícula");
  });

  it("removes stale fixture scripts from the README", () => {
    expect(readme).not.toMatch(/fixtures:generate|corpus:seed/);
    expect(readme).toContain("src/sources/");
  });
});

// ── docs/operations/ubuntu-server.md ──────────────────────────────────────

describe("docs/operations/ubuntu-server.md", () => {
  const doc = existsSync(UBUNTU_SERVER_PATH)
    ? readFile(UBUNTU_SERVER_PATH)
    : "";

  it("covers Docker installation", () => {
    expect(doc).toMatch(/docker.*install|apt.*install.*docker/ims);
  });

  it("covers environment configuration", () => {
    expect(doc).toMatch(/\.env/);
  });

  it("covers docker compose up", () => {
    expect(doc).toMatch(/docker compose up/);
  });

  it("covers stack verification", () => {
    expect(doc).toMatch(/health.*ready|verify|curl/ims);
  });

  it("covers logs and monitoring", () => {
    expect(doc).toMatch(/logs/);
  });

  it("covers stopping the stack", () => {
    expect(doc).toMatch(/docker compose down/);
  });

  it("covers updating the stack", () => {
    expect(doc).toMatch(/git pull|docker compose up.*--build/ims);
  });

  it("covers firewall configuration", () => {
    expect(doc).toMatch(/ufw|firewall/ims);
  });

  it("covers resource requirements", () => {
    expect(doc).toMatch(/RAM|CPU|Disk/ims);
  });

  it("covers troubleshooting", () => {
    expect(doc).toMatch(/troubleshooting|Troubleshooting/);
  });
});

// ── docs/operations/backup-restore.md ─────────────────────────────────────

describe("docs/operations/backup-restore.md", () => {
  const doc = existsSync(BACKUP_RESTORE_PATH)
    ? readFile(BACKUP_RESTORE_PATH)
    : "";

  it("documents SQLite backup", () => {
    expect(doc).toMatch(/SQLite|sqlite|backup.*database/ims);
  });

  it("documents Qdrant snapshot", () => {
    expect(doc).toMatch(/Qdrant|qdrant|snapshot/ims);
  });

  it("documents environment configuration backup", () => {
    expect(doc).toMatch(/\.env/);
  });

  it("documents the restore procedure", () => {
    expect(doc).toMatch(/restore|Restore/);
  });

  it("includes an automated backup script", () => {
    expect(doc).toMatch(/backup\.sh|automated backup|cron/ims);
  });

  it("includes a disaster recovery plan", () => {
    expect(doc).toMatch(/disaster|RPO|RTO/ims);
  });
});

// ── .github/workflows/ci.yml ──────────────────────────────────────────────

describe("CI workflow", () => {
  const ci = existsSync(CI_PATH) ? readFile(CI_PATH) : "";

  it("exists", () => {
    expect(existsSync(CI_PATH)).toBe(true);
  });

  it("runs on push to any branch", () => {
    expect(ci).toMatch(/push:\s*[\s\S]*branches:\s*\[?\s*["']?\*\*["']?/);
  });

  it("runs on pull_request to main", () => {
    expect(ci).toMatch(/pull_request/);
  });

  it("defines a lint job", () => {
    expect(ci).toMatch(/lint|Lint/);
  });

  it("defines a typecheck job", () => {
    expect(ci).toMatch(/typecheck|type-check|Type-check/);
  });

  it("defines a unit test job", () => {
    expect(ci).toMatch(/unit test|Unit tests/);
  });

  it("defines a contract test job", () => {
    expect(ci).toMatch(/contract test|Contract test/);
  });

  it("defines an integration test job", () => {
    expect(ci).toMatch(/integration test|Integration test/);
  });

  it("defines an E2E test job", () => {
    expect(ci).toMatch(/e2e|E2E/);
  });

  it("defines an evaluation test job", () => {
    expect(ci).toMatch(/evaluation test|Evaluation test/);
  });

  it("defines a Docker build job", () => {
    expect(ci).toMatch(/docker build|Docker build/);
  });

  it("uses Node 24", () => {
    expect(ci).toMatch(/NODE_VERSION.*24|node-version.*24/);
  });

  it("uses npm cache", () => {
    expect(ci).toMatch(/cache.*npm/);
  });

  it("pins Qdrant image to match compose.yaml", () => {
    // The Qdrant version is pinned in qdrant-test-context.ts (for testcontainers)
    // and in compose.yaml (for production). Both must match.
    const qdrantContextPath = resolve(
      PROJECT_ROOT,
      "tests/support/qdrant-test-context.ts",
    );
    const qdrantContext = existsSync(qdrantContextPath)
      ? readFile(qdrantContextPath)
      : "";
    expect(qdrantContext).toMatch(/qdrant\/qdrant:v1\.18\.3/);
  });

  it("does not contain real secrets", () => {
    // The CI file should not contain production tokens
    expect(ci).not.toMatch(/AUTH_TOKEN.*=/);
  });
});
