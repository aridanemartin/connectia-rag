import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { systemClock } from "../../shared/clock.js";
import type { Clock } from "../../shared/shared.types.js";
import type {
  AppliedMigrationRow,
  DatabaseConnection,
  Migration,
} from "./persistence.types.js";

export type { AppliedMigrationRow, Migration } from "./persistence.types.js";

function migrationsDirectory(): string {
  const besideModule = fileURLToPath(new URL("./migrations/", import.meta.url));
  return existsSync(besideModule)
    ? besideModule
    : resolve("src/infra/persistence/migrations");
}

/** Every `NNN_name.sql` file of the migrations directory, ordered by name. */
function defaultMigrations(): Migration[] {
  const directory = migrationsDirectory();
  return readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({
      id: name.slice(0, -".sql".length),
      sql: readFileSync(join(directory, name), "utf8"),
    }));
}

function checksum(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

export function migrate(
  database: DatabaseConnection,
  migrations: readonly Migration[] = defaultMigrations(),
  clock: Clock = systemClock,
): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const findApplied = database.prepare<[string], AppliedMigrationRow>(
    "SELECT checksum FROM schema_migrations WHERE id = ?",
  );
  const recordApplied = database.prepare(
    "INSERT INTO schema_migrations (id, checksum, applied_at) VALUES (?, ?, ?)",
  );
  const applyMigration = database.transaction((migration: Migration) => {
    const sql = migration.sql;
    const migrationChecksum = checksum(sql);
    const applied = findApplied.get(migration.id);
    if (applied) {
      if (applied.checksum !== migrationChecksum) {
        throw new Error(
          `Migration ${migration.id} checksum does not match the applied migration`,
        );
      }
      return;
    }
    database.exec(sql);
    recordApplied.run(
      migration.id,
      migrationChecksum,
      clock.now().toISOString(),
    );
  }).immediate;

  for (const migration of migrations) {
    applyMigration(migration);
  }
}
