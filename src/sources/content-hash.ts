import { createHash } from "node:crypto";
import type { ExtractedDocument } from "./sources.types.js";

export const BYTE_ORDER_MARK = "\uFEFF";
export const UNICODE_WHITE_SPACE_CHARACTER = /\p{White_Space}/u;
export const CONTROL_OR_FORMAT_CHARACTER = /[\p{Cc}\p{Cf}]/u;

/**
 * Normalize parser text without flattening document structure. Unicode line
 * separators become line breaks, paragraph separators become paragraph breaks,
 * and other Unicode White_Space is collapsed horizontally. U+FEFF is always
 * removed as parser/encoding noise. After structural separators are preserved,
 * non-whitespace controls and formats are discarded before horizontal
 * White_Space is collapsed, so removed noise cannot expose a second whitespace
 * run. NFC is applied last so eligibility, chunking, and hashing share one
 * idempotent form.
 */
export function normalizeExtractedText(value: string): string {
  return value
    .split(BYTE_ORDER_MARK)
    .join("")
    .replace(/\r\n?/gu, "\n")
    .split("\u0085")
    .join("\n")
    .split("\u2028")
    .join("\n")
    .split("\u2029")
    .join("\n\n")
    .split("\n")
    .map((line) =>
      Array.from(line)
        .filter(
          (character) =>
            !CONTROL_OR_FORMAT_CHARACTER.test(character) ||
            UNICODE_WHITE_SPACE_CHARACTER.test(character),
        )
        .join("")
        .replace(/\p{White_Space}+/gu, " ")
        .trim(),
    )
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim()
    .normalize("NFC");
}

/** Text of the non-image blocks, one per line, in normalized form. */
export function normalizedDocumentText(doc: ExtractedDocument): string {
  return normalizeExtractedText(
    doc.blocks
      .filter((block) => block.kind !== "image")
      .map((block) => block.text)
      .join("\n"),
  );
}

/**
 * Stable sha256 (hex) of a document's meaningful content: its normalized text
 * plus the sorted link URLs, so markup noise never changes the hash.
 */
export function contentHashOf(doc: ExtractedDocument): string {
  const urls = doc.blocks
    .flatMap((block) => block.links.map((link) => link.url))
    .sort();
  return createHash("sha256")
    .update(`${normalizedDocumentText(doc)}\n${urls.join("\n")}`)
    .digest("hex");
}
