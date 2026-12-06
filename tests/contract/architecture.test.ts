import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Enforces the module architecture described in AGENTS.md ("Module
// Architecture") and docs/adr/0003-modulos-por-concepto-del-glosario.md.
// Do not weaken these rules to make a change pass: move the code or add a
// port interface in the consuming module's .types.ts instead.

const SRC = resolve(process.cwd(), "src");

/** Modules each module may import from (besides itself). */
const ALLOWED_DEPENDENCIES: Record<string, readonly string[]> = {
  shared: [],
  config: ["shared"],
  access: ["shared", "config"],
  sources: ["shared", "config", "access", "infra"],
  documents: ["shared", "config", "access", "sources", "infra"],
  questions: ["shared", "config", "access", "sources", "documents", "infra"],
  health: ["shared", "config", "infra"],
  diagnostics: ["shared", "config", "infra"],
  infra: ["shared", "config", "access", "sources", "documents", "health"],
  api: [
    "shared",
    "config",
    "access",
    "sources",
    "documents",
    "questions",
    "health",
    "diagnostics",
    "infra",
  ],
  composition: [
    "shared",
    "config",
    "access",
    "sources",
    "documents",
    "questions",
    "health",
    "diagnostics",
    "infra",
  ],
};

/** Modules whose implementations only composition/ may import. */
const ADAPTER_MODULES = new Set(["infra"]);

/** Type-only files a .types.ts may import besides other .types.ts files. */
const TYPE_SOURCE_PATTERN = /\.(types|schema|schemas)\.ts$/;

const IMPORT_PATTERN =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

interface ImportEdge {
  from: string;
  to: string;
}

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(path);
    }
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function toSrcPath(absolute: string): string {
  return relative(SRC, absolute).split(sep).join("/");
}

function collectImports(): ImportEdge[] {
  return listSourceFiles(SRC).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return [...source.matchAll(IMPORT_PATTERN)].map((match) => {
      const specifier = (match[1] ?? match[2]) as string;
      const target = resolve(dirname(file), specifier).replace(/\.js$/, ".ts");
      return { from: toSrcPath(file), to: toSrcPath(target) };
    });
  });
}

/** Top-level module of a src-relative path; `null` for entry points. */
function moduleOf(path: string): string | null {
  const [first, ...rest] = path.split("/");
  if (rest.length === 0) {
    return null; // src/server.ts, src/server.types.ts
  }
  return first ?? null;
}

function isEntryPoint(path: string): boolean {
  return moduleOf(path) === null || path.endsWith(".cli.ts");
}

const edges = collectImports();

describe("Module architecture", () => {
  it("finds the source files and their imports", () => {
    expect(edges.length).toBeGreaterThan(100);
  });

  it("every top-level folder of src/ has dependency rules", () => {
    const modules = new Set(
      listSourceFiles(SRC)
        .map((file) => moduleOf(toSrcPath(file)))
        .filter((module): module is string => module !== null),
    );
    const unknown = [...modules].filter(
      (module) => !(module in ALLOWED_DEPENDENCIES),
    );
    expect(unknown, "add new modules to ALLOWED_DEPENDENCIES").toEqual([]);
  });

  it("a .types.ts file only imports other type files", () => {
    const violations = edges
      .filter(({ from }) => from.endsWith(".types.ts"))
      .filter(({ to }) => !TYPE_SOURCE_PATTERN.test(to))
      .map(({ from, to }) => `${from} → ${to}`);
    expect(
      violations,
      "declare a port interface in a .types.ts instead of importing an implementation",
    ).toEqual([]);
  });

  it("dependencies between modules point one way", () => {
    const violations = edges
      .filter(({ from }) => !isEntryPoint(from))
      .filter(({ from, to }) => {
        const source = moduleOf(from) as string;
        const target = moduleOf(to);
        if (target === null) {
          return true; // only entry points may import server.ts
        }
        if (source === target) {
          return false;
        }
        return !(ALLOWED_DEPENDENCIES[source] ?? []).includes(target);
      })
      .map(({ from, to }) => `${from} → ${to}`);
    expect(violations, "see AGENTS.md › Dependency rules").toEqual([]);
  });

  it("only composition/ and entry points import adapter implementations", () => {
    const violations = edges
      .filter(({ from }) => !isEntryPoint(from))
      .filter(({ from }) => moduleOf(from) !== "composition")
      .filter(({ from, to }) => moduleOf(from) !== moduleOf(to))
      .filter(({ to }) => ADAPTER_MODULES.has(moduleOf(to) ?? ""))
      .filter(({ to }) => !to.endsWith(".types.ts"))
      .map(({ from, to }) => `${from} → ${to}`);
    expect(
      violations,
      "domain modules may only import the .types.ts of infra/",
    ).toEqual([]);
  });

  it("infra/ only imports the .types.ts of the modules it adapts", () => {
    const violations = edges
      .filter(({ from }) => moduleOf(from) === "infra")
      .filter(({ to }) => moduleOf(to) !== "infra")
      .filter(({ to }) => !["shared", "config"].includes(moduleOf(to) ?? ""))
      .filter(({ to }) => !to.endsWith(".types.ts"))
      .map(({ from, to }) => `${from} → ${to}`);
    expect(violations).toEqual([]);
  });
});
