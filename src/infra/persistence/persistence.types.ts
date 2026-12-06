import type Database from "better-sqlite3";

// ── database.ts ─────────────────────────────────────────────────────

export type DatabaseConnection = Database.Database;

// ── migrate.ts ──────────────────────────────────────────────────────

export interface Migration {
  id: string;
  sql: string;
}

export interface AppliedMigrationRow {
  checksum: string;
}
