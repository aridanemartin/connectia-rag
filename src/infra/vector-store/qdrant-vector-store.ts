import { QdrantClient } from "@qdrant/js-client-rest";
import type { AppConfig } from "../../config/config.types.js";
import type {
  ChunkPayload,
  QdrantClientLike,
  SearchHit,
  VectorConfiguration,
  VectorPoint,
  VectorStore,
  VectorStoreHealth,
} from "../../questions/questions.types.js";

export type {
  QdrantClientLike,
  VectorConfiguration,
} from "../../questions/questions.types.js";

/**
 * Thrown when a Qdrant operation fails (invalid payload, dimension mismatch,
 * or store unavailability). The code identifies the specific failure.
 */
export class VectorStoreError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "VectorStoreError";
  }
}

function readUnnamedVectorConfiguration(
  value: unknown,
): VectorConfiguration | null {
  if (
    typeof value !== "object" ||
    value === null ||
    !("size" in value) ||
    typeof value.size !== "number" ||
    !("distance" in value) ||
    typeof value.distance !== "string"
  ) {
    return null;
  }
  return { size: value.size, distance: value.distance };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isExtractedLink(
  value: unknown,
): value is ChunkPayload["links"][number] {
  return (
    typeof value === "object" &&
    value !== null &&
    "text" in value &&
    typeof value.text === "string" &&
    "url" in value &&
    isNonEmptyString(value.url)
  );
}

function parseChunkPayload(value: unknown): ChunkPayload {
  if (
    typeof value !== "object" ||
    value === null ||
    !("documentId" in value) ||
    !isNonEmptyString(value.documentId) ||
    !("versionId" in value) ||
    !isNonEmptyString(value.versionId) ||
    !("documentTitle" in value) ||
    !isNonEmptyString(value.documentTitle) ||
    !("academicYear" in value) ||
    !isNonEmptyString(value.academicYear) ||
    !("sectionPath" in value) ||
    !Array.isArray(value.sectionPath) ||
    !value.sectionPath.every(isNonEmptyString) ||
    !("section" in value) ||
    !isNonEmptyString(value.section) ||
    !("chunkIndex" in value) ||
    !Number.isInteger(value.chunkIndex) ||
    typeof value.chunkIndex !== "number" ||
    value.chunkIndex < 0 ||
    !("contentHash" in value) ||
    !isNonEmptyString(value.contentHash) ||
    !("text" in value) ||
    !isNonEmptyString(value.text) ||
    !("links" in value) ||
    !Array.isArray(value.links) ||
    !value.links.every(isExtractedLink)
  ) {
    throw new VectorStoreError("VECTOR_PAYLOAD_INVALID");
  }

  return {
    documentId: value.documentId,
    versionId: value.versionId,
    documentTitle: value.documentTitle,
    academicYear: value.academicYear,
    sectionPath: [...value.sectionPath],
    section: value.section,
    chunkIndex: value.chunkIndex,
    contentHash: value.contentHash,
    text: value.text,
    links: value.links.map((link) => ({ text: link.text, url: link.url })),
  };
}

/**
 * VectorStore backed by Qdrant: ensures the collection matches expected
 * dimensions, upserts points, searches by version filter, lists version chunks,
 * deletes versions, and reports health. Key methods: ensureCollection, upsert,
 * search, listVersion, deleteVersion, health.
 */
export class QdrantVectorStore implements VectorStore {
  private readonly client: QdrantClientLike;

  constructor(
    private readonly config: AppConfig,
    client?: QdrantClientLike,
  ) {
    this.client =
      client ??
      new QdrantClient({
        url: config.QDRANT_URL,
        checkCompatibility: false,
        timeout: config.DEPENDENCY_TIMEOUT_MS,
      });
  }

  async ensureCollection(dimensions: number): Promise<void> {
    const collections = await this.client.getCollections();
    const exists = collections.collections.some(
      ({ name }) => name === this.config.QDRANT_COLLECTION,
    );
    if (!exists) {
      await this.client.createCollection(this.config.QDRANT_COLLECTION, {
        vectors: { size: dimensions, distance: "Cosine" },
      });
      return;
    }

    const collection = await this.client.getCollection(
      this.config.QDRANT_COLLECTION,
    );
    const vectors = readUnnamedVectorConfiguration(
      collection.config.params.vectors,
    );
    if (
      !vectors ||
      vectors.size !== dimensions ||
      vectors.distance !== "Cosine"
    ) {
      throw new VectorStoreError("VECTOR_DIMENSION_MISMATCH");
    }
  }

  async upsert(points: VectorPoint[]): Promise<void> {
    await this.client.upsert(this.config.QDRANT_COLLECTION, {
      wait: true,
      points: points.map((point) => ({
        id: point.id,
        vector: point.vector,
        payload: { ...point.payload },
      })),
    });
  }

  async search(
    vector: number[],
    allowedVersionIds: string[],
    limit: number,
    scoreThreshold: number,
  ): Promise<SearchHit[]> {
    if (allowedVersionIds.length === 0) {
      return [];
    }

    const result = await this.client.query(this.config.QDRANT_COLLECTION, {
      query: vector,
      filter: {
        must: [
          {
            key: "versionId",
            match: { any: allowedVersionIds },
          },
        ],
      },
      score_threshold: scoreThreshold,
      limit,
      with_payload: true,
    });

    return result.points.map((point) => {
      if (typeof point.id !== "string") {
        throw new VectorStoreError("VECTOR_PAYLOAD_INVALID");
      }
      return {
        id: point.id,
        score: point.score,
        payload: parseChunkPayload(point.payload),
      };
    });
  }

  async listVersion(versionId: string): Promise<ChunkPayload[]> {
    const chunks: ChunkPayload[] = [];
    let offset: Awaited<
      ReturnType<QdrantClientLike["scroll"]>
    >["next_page_offset"];

    for (;;) {
      const page = await this.client.scroll(this.config.QDRANT_COLLECTION, {
        filter: {
          must: [{ key: "versionId", match: { value: versionId } }],
        },
        limit: 100,
        ...(offset === undefined ? {} : { offset }),
        with_payload: true,
        with_vector: false,
      });
      chunks.push(
        ...page.points.map((point) => parseChunkPayload(point.payload)),
      );
      if (
        page.next_page_offset === null ||
        page.next_page_offset === undefined
      ) {
        break;
      }
      offset = page.next_page_offset;
    }

    return chunks.sort((left, right) => left.chunkIndex - right.chunkIndex);
  }

  async deleteVersion(versionId: string): Promise<void> {
    await this.client.delete(this.config.QDRANT_COLLECTION, {
      wait: true,
      filter: {
        must: [{ key: "versionId", match: { value: versionId } }],
      },
    });
  }

  async health(): Promise<VectorStoreHealth> {
    try {
      const collections = await this.client.getCollections();
      const exists = collections.collections.some(
        ({ name }) => name === this.config.QDRANT_COLLECTION,
      );
      if (!exists) {
        return { qdrant: true, collection: false, dimensions: 0 };
      }

      try {
        const collection = await this.client.getCollection(
          this.config.QDRANT_COLLECTION,
        );
        const vectors = readUnnamedVectorConfiguration(
          collection.config.params.vectors,
        );
        return {
          qdrant: true,
          collection:
            collection.status !== "red" &&
            vectors !== null &&
            vectors.distance === "Cosine" &&
            vectors.size === this.config.EMBEDDING_DIMENSIONS,
          dimensions: vectors?.size ?? 0,
        };
      } catch {
        return { qdrant: true, collection: false, dimensions: 0 };
      }
    } catch {
      return { qdrant: false, collection: false, dimensions: 0 };
    }
  }
}
