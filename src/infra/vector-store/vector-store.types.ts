import type { QdrantClient } from "@qdrant/js-client-rest";
import type { ExtractedLink } from "../../sources/sources.types.js";

// ── VectorStore port ────────────────────────────────────────────────

export interface ChunkPayload {
  documentId: string;
  versionId: string;
  documentTitle: string;
  academicYear: string;
  sectionPath: string[];
  section: string;
  chunkIndex: number;
  contentHash: string;
  text: string;
  links: ExtractedLink[];
}

export interface VectorPoint {
  id: string;
  vector: number[];
  payload: ChunkPayload;
}

export interface SearchHit {
  id: string;
  score: number;
  payload: ChunkPayload;
}

export interface VectorStoreHealth {
  qdrant: boolean;
  collection: boolean;
  dimensions: number;
}

export interface VectorStore {
  ensureCollection(dimensions: number): Promise<void>;
  upsert(points: VectorPoint[]): Promise<void>;
  search(
    vector: number[],
    allowedVersionIds: string[],
    limit: number,
    scoreThreshold: number,
  ): Promise<SearchHit[]>;
  listVersion(versionId: string): Promise<ChunkPayload[]>;
  deleteVersion(versionId: string): Promise<void>;
  health(): Promise<VectorStoreHealth>;
}

// ── qdrant-vector-store.ts ──────────────────────────────────────────

export type QdrantClientLike = Pick<
  QdrantClient,
  | "getCollections"
  | "getCollection"
  | "createCollection"
  | "upsert"
  | "query"
  | "scroll"
  | "delete"
>;

export interface VectorConfiguration {
  size: number;
  distance: string;
}

/**
 * Thrown by a VectorStore when an operation fails (invalid payload, dimension mismatch,
 * or store unavailability). The code identifies the specific failure.
 */
export class VectorStoreError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "VectorStoreError";
  }
}
