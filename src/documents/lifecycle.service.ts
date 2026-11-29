import { visibleAudiences } from "../sources/audience.js";
import type { Audience } from "../sources/sources.types.js";
import type {
  DocumentVersion,
  LifecycleReader,
  LifecycleServiceReader,
  LifecycleSourceReader,
} from "./document.types.js";

export type {
  LifecycleReader,
  LifecycleServiceReader,
  LifecycleSourceReader,
} from "./document.types.js";

/**
 * Coordinates document-version lifecycle operations (activate, archive) and
 * exposes which versions are allowed for answers and previews, delegating
 * the underlying persistence to a LifecycleServiceReader.
 */
export class LifecycleService implements LifecycleReader {
  constructor(
    private readonly documents: LifecycleServiceReader,
    private readonly sources: LifecycleSourceReader,
  ) {}

  activate(documentId: string, versionId: string): DocumentVersion {
    return this.documents.activate(documentId, versionId);
  }

  archive(documentId: string, versionId: string): DocumentVersion {
    return this.documents.archive(documentId, versionId);
  }

  allowedActiveVersions(audience: Audience): string[] {
    return this.sources.activeVersionIdsForAudiences(
      visibleAudiences(audience),
    );
  }

  allowedPreviewVersions(documentId: string, versionId: string): string[] {
    return this.documents.previewVersionIds(documentId, versionId);
  }
}
