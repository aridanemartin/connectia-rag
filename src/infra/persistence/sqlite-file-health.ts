import type { SqliteHealth } from "../../health/health.types.js";
import { closeDatabase, openDatabase } from "./database.js";

/**
 * Sqlite health probe that runs a quick_check pragma against the database
 * file at the configured path. Key method: health().
 */
export class SqliteFileHealth implements SqliteHealth {
  constructor(private readonly path: string) {}

  health(): boolean {
    const database = openDatabase(this.path);
    try {
      const result = database.pragma("quick_check", { simple: true });
      return result === "ok";
    } finally {
      closeDatabase(database);
    }
  }
}
