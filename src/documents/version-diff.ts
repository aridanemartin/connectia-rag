import type { ChunkPayload } from "../infra/vector-store/vector-store.types.js";
import type { ChunkView, VersionDiff } from "./document.types.js";

export function toChunkView(chunk: ChunkPayload): ChunkView {
  return {
    chunkIndex: chunk.chunkIndex,
    section: chunk.section,
    sectionPath: [...chunk.sectionPath],
    characters: chunk.text.length,
    text: chunk.text,
    links: chunk.links.map((link) => ({ ...link })),
  };
}

function groupChunks(chunks: readonly ChunkPayload[]) {
  const groups = new Map<string, ChunkPayload[]>();
  for (const chunk of chunks) {
    const key = chunk.sectionPath.join(" › ");
    const group = groups.get(key) ?? [];
    group.push(chunk);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort((left, right) => left.chunkIndex - right.chunkIndex);
  }
  return groups;
}

function sameLinks(
  left: ChunkPayload["links"],
  right: ChunkPayload["links"],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (link, index) =>
        link.text === right[index]?.text && link.url === right[index]?.url,
    )
  );
}

/**
 * Compares the chunks of a target Versión with those of the active one,
 * section by section, and reports added, removed and changed chunks.
 */
export function buildVersionDiff(
  activeChunks: readonly ChunkPayload[],
  targetChunks: readonly ChunkPayload[],
  againstVersionId: string | null,
): VersionDiff {
  const activeGroups = groupChunks(activeChunks);
  const targetGroups = groupChunks(targetChunks);
  const added: ChunkView[] = [];
  const removed: ChunkView[] = [];
  const changed: VersionDiff["changed"] = [];
  let unchangedCount = 0;

  for (const [key, targetGroup] of targetGroups) {
    const activeGroup = activeGroups.get(key);
    if (!activeGroup) {
      added.push(...targetGroup.map(toChunkView));
      continue;
    }
    const shared = Math.min(activeGroup.length, targetGroup.length);
    for (let index = 0; index < shared; index += 1) {
      const before = activeGroup[index] as ChunkPayload;
      const after = targetGroup[index] as ChunkPayload;
      if (before.text !== after.text || !sameLinks(before.links, after.links)) {
        changed.push({
          before: toChunkView(before),
          after: toChunkView(after),
        });
      } else {
        unchangedCount += 1;
      }
    }
    removed.push(...activeGroup.slice(shared).map(toChunkView));
    added.push(...targetGroup.slice(shared).map(toChunkView));
  }
  for (const [key, activeGroup] of activeGroups) {
    if (!targetGroups.has(key)) {
      removed.push(...activeGroup.map(toChunkView));
    }
  }

  return { againstVersionId, added, removed, changed, unchangedCount };
}
