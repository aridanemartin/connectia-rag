import { v5 as uuidv5 } from "uuid";
import { normalizeExtractedText } from "../sources/content-hash.js";
import type {
  ExtractedBlock,
  ExtractedLink,
  VersionWarning,
} from "../sources/sources.types.js";
import type {
  DraftSection,
  RenderedBlock,
  SectionChunk,
  SectionChunkInput,
  SectionChunkResult,
} from "./document.types.js";
import { CHUNK_POINT_NAMESPACE } from "./text-chunker.js";

const MAX_CHUNK_CHARS = 1500;
const MIN_SECTION_CHARS = 150;
const BARE_URL = /https?:\/\/\S+/gu;
const TRAILING_PUNCTUATION = /[.,;:)]+$/u;

/** Replaces bare URLs by "[enlace]" and returns them as links. */
function renderBlock(block: ExtractedBlock): RenderedBlock {
  const links: ExtractedLink[] = [...block.links];
  const text = normalizeExtractedText(block.text).replace(BARE_URL, (match) => {
    const url = match.replace(TRAILING_PUNCTUATION, "");
    const rest = match.slice(url.length);
    if (!links.some((link) => link.url === url)) {
      links.push({ text: url, url });
    }
    return `[enlace]${rest}`;
  });
  return { text, links };
}

function sectionText(blocks: readonly RenderedBlock[]): string {
  return blocks.map((block) => block.text).join("\n");
}

/**
 * Turns an extracted Source document into one chunk per heading section.
 * Short sections (< 150 chars) are merged with a sibling, long ones (> 1500)
 * are split at block boundaries with a one-block overlap, and every chunk
 * carries the links of its own blocks. Key method: split(input).
 */
export class SectionChunker {
  /**
   * @param input document identity, content hash and the extracted blocks.
   * @returns chunks in document order, section count, text length and warnings.
   */
  split(input: SectionChunkInput): SectionChunkResult {
    const warnings: VersionWarning[] = [];
    const sections = this.buildSections(input);
    const hasHeadings = input.document.blocks.some(
      (block) => block.kind === "heading",
    );
    if (!hasHeadings) {
      warnings.push({
        code: "NO_SECTIONS",
        message:
          "El documento no tiene encabezados; no se pueden crear secciones.",
        section: null,
      });
      return { chunks: [], sectionCount: 0, textLength: 0, warnings };
    }

    const rendered = new Map<DraftSection, RenderedBlock[]>();
    const keep: DraftSection[] = [];
    for (const section of sections) {
      const blocks = section.blocks
        .map(renderBlock)
        .filter((block) => block.text.length > 0);
      if (blocks.length > 0) {
        rendered.set(section, blocks);
        keep.push(section);
      } else if (section.blocks.some((block) => block.kind === "image")) {
        warnings.push({
          code: "IMAGE_ONLY_SECTION",
          message: `La sección "${section.name}" solo contiene imágenes sin texto.`,
          section: section.name,
        });
      }
    }

    const merged = this.mergeShort(keep, rendered);
    const chunks: SectionChunk[] = [];
    let textLength = 0;
    for (const section of merged) {
      const blocks = rendered.get(section) ?? [];
      textLength += sectionText(blocks).length;
      for (const group of this.splitLong(blocks)) {
        chunks.push(this.toChunk(input, section, group, chunks.length));
      }
    }
    return { chunks, sectionCount: merged.length, textLength, warnings };
  }

  private buildSections(input: SectionChunkInput): DraftSection[] {
    const sections: DraftSection[] = [];
    const stack: DraftSection[] = [];
    let current: DraftSection | null = null;
    const preamble: ExtractedBlock[] = [];
    for (const block of input.document.blocks) {
      if (block.kind === "heading") {
        const name = normalizeExtractedText(block.text);
        if (name.length === 0) continue;
        const level = block.level ?? 1;
        while (stack.length > 0 && (stack.at(-1)?.level ?? 0) >= level) {
          stack.pop();
        }
        const parent = stack.at(-1);
        current = {
          name,
          level,
          id: sections.length + 1,
          parentId: parent?.id ?? -1,
          path: [...(parent?.path ?? []), name],
          blocks: [],
        };
        sections.push(current);
        stack.push(current);
      } else if (current) {
        current.blocks.push(block);
      } else {
        preamble.push(block);
      }
    }
    if (preamble.length > 0) {
      sections.unshift({
        name: input.documentTitle,
        level: 0,
        id: 0,
        parentId: -1,
        path: [],
        blocks: preamble,
      });
    }
    return sections;
  }

  private mergeShort(
    list: DraftSection[],
    rendered: Map<DraftSection, RenderedBlock[]>,
  ): DraftSection[] {
    const isShort = (section: DraftSection) =>
      sectionText(rendered.get(section) ?? []).length < MIN_SECTION_CHARS;
    /** Joins `first` and `second` (document order) into `first`. */
    const join = (first: DraftSection, second: DraftSection) => {
      const name = `${first.name} · ${second.name}`;
      rendered.set(first, [
        ...(rendered.get(first) ?? []),
        ...(rendered.get(second) ?? []),
      ]);
      first.name = name;
      first.path = [...first.path.slice(0, -1), name];
    };

    const sections = [...list];
    for (let i = 0; i < sections.length; i++) {
      const current = sections[i];
      if (!current || current.level === 0) continue;
      while (isShort(current)) {
        const next = this.findSibling(sections, i, 1);
        if (next !== -1) {
          join(current, sections[next] as DraftSection);
          sections.splice(next, 1);
          continue;
        }
        const previous = this.findSibling(sections, i, -1);
        if (previous === -1) break;
        const target = sections[previous] as DraftSection;
        join(target, current);
        sections.splice(i, 1);
        i--;
        break;
      }
    }
    return sections;
  }

  /** Nearest section at the same level and parent, or -1 when none. */
  private findSibling(
    sections: readonly DraftSection[],
    from: number,
    step: 1 | -1,
  ): number {
    const origin = sections[from] as DraftSection;
    for (let j = from + step; j >= 0 && j < sections.length; j += step) {
      const other = sections[j] as DraftSection;
      if (other.level < origin.level) return -1;
      if (other.level === origin.level) {
        return other.parentId === origin.parentId ? j : -1;
      }
    }
    return -1;
  }

  private splitLong(blocks: readonly RenderedBlock[]): RenderedBlock[][] {
    if (sectionText(blocks).length <= MAX_CHUNK_CHARS) return [[...blocks]];
    const groups: RenderedBlock[][] = [];
    let group: RenderedBlock[] = [];
    let hasNew = false;
    for (const block of blocks) {
      const candidate = sectionText([...group, block]).length;
      if (group.length > 0 && hasNew && candidate > MAX_CHUNK_CHARS) {
        groups.push(group);
        const overlap = group.at(-1);
        group =
          overlap &&
          group.length > 1 &&
          sectionText([overlap, block]).length <= MAX_CHUNK_CHARS
            ? [overlap]
            : [];
        hasNew = false;
      }
      group.push(block);
      hasNew = true;
    }
    if (hasNew) groups.push(group);
    return groups;
  }

  private toChunk(
    input: SectionChunkInput,
    section: DraftSection,
    blocks: readonly RenderedBlock[],
    chunkIndex: number,
  ): SectionChunk {
    const text = sectionText(blocks);
    const links: ExtractedLink[] = [];
    for (const link of blocks.flatMap((block) => block.links)) {
      if (!links.some((l) => l.url === link.url && l.text === link.text)) {
        links.push(link);
      }
    }
    return {
      documentId: input.documentId,
      versionId: input.versionId,
      documentTitle: input.documentTitle,
      academicYear: input.academicYear,
      sectionPath: section.path,
      section: section.name,
      chunkIndex,
      contentHash: input.contentHash,
      text,
      links,
      pointId: uuidv5(
        `${input.versionId}:${chunkIndex}`,
        CHUNK_POINT_NAMESPACE,
      ),
      embeddingText: `${[input.documentTitle, ...section.path].join(" › ")}\n\n${text}`,
    };
  }
}
