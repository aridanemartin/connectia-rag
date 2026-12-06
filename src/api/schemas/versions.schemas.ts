import {
  documentVersionStates,
  versionWarningCodes,
} from "../../documents/document.types.js";
import { relatedLinkSchema } from "./common.schemas.js";
import { z } from "./zod.js";

export const versionIdParamsSchema = z.object({ versionId: z.uuid() }).strict();

const versionWarningSchema = z
  .object({
    code: z.enum(versionWarningCodes),
    message: z.string(),
    section: z.string().nullable(),
  })
  .strict();

export const versionSummarySchema = z
  .object({
    versionId: z.uuid(),
    state: z.enum(documentVersionStates),
    academicYear: z.string(),
    contentHash: z.string(),
    textLength: z.number().int().nonnegative(),
    warnings: z.array(versionWarningSchema),
    createdAt: z.iso.datetime(),
  })
  .strict()
  .openapi("VersionSummary");

export const chunkViewSchema = z
  .object({
    chunkIndex: z.number().int().nonnegative(),
    section: z.string(),
    sectionPath: z.array(z.string()),
    characters: z.number().int().nonnegative(),
    text: z.string(),
    links: z.array(relatedLinkSchema),
  })
  .strict()
  .openapi("ChunkView");

const changedChunkSchema = z
  .object({ before: chunkViewSchema, after: chunkViewSchema })
  .strict();

export const versionDiffSchema = z
  .object({
    againstVersionId: z.uuid().nullable(),
    added: z.array(chunkViewSchema),
    removed: z.array(chunkViewSchema),
    changed: z.array(changedChunkSchema),
    unchangedCount: z.number().int().nonnegative(),
  })
  .strict()
  .openapi("VersionDiff");

export const versionStateChangeSchema = z
  .object({
    documentId: z.uuid(),
    versionId: z.uuid(),
    state: z.enum(documentVersionStates),
  })
  .strict()
  .openapi("VersionStateChange");
