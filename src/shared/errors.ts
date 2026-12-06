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
