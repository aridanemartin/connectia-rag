import { isRecord } from "./guards.js";

/**
 * Thrown when a persistence write conflicts with existing data (e.g. a
 * duplicate Source URL or a version id reused with different content).
 */
export class PersistenceConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PersistenceConflictError";
  }
}

/**
 * Thrown when a requested entity is not found in the database.
 */
export class PersistenceNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PersistenceNotFoundError";
  }
}

/**
 * Reads the `code` tag that domain and gate errors carry, usually attached
 * with `Object.assign(new Error(message), { code })`. Returns null when the
 * thrown value is not an object or carries no string `code`, so callers decide
 * their own fallback instead of sharing one.
 */
export function readErrorCode(error: unknown): string | null {
  return isRecord(error) && typeof error.code === "string" ? error.code : null;
}
