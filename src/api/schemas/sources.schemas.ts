import { audiences } from "../../access/access.types.js";
import {
  checkOutcomes,
  sourceKinds,
  sourceStatuses,
} from "../../sources/sources.types.js";
import { z } from "./zod.js";

/** Curso académico: `AAAA-AAAA` with consecutive years. */
const academicYearSchema = z
  .string()
  .regex(/^\d{4}-\d{4}$/u)
  .refine((value) => {
    const [start, end] = value.split("-").map(Number);
    return end === start + 1;
  });
const titleSchema = z.string().trim().min(1).max(300);

export const createSourceRequestSchema = z
  .object({
    url: z.string().min(1),
    title: titleSchema,
    academicYear: academicYearSchema,
    audience: z.enum(audiences),
    requiresReview: z.boolean().default(false),
  })
  .strict()
  .openapi("CreateSourceRequest");

export const updateSourceRequestSchema = z
  .object({
    url: z.string().min(1).optional(),
    title: titleSchema.optional(),
    academicYear: academicYearSchema.optional(),
    audience: z.enum(audiences).optional(),
    requiresReview: z.boolean().optional(),
  })
  .strict()
  .openapi("UpdateSourceRequest");

export const sourceIdParamsSchema = z.object({ sourceId: z.uuid() }).strict();

export const sourceSchema = z
  .object({
    id: z.uuid(),
    documentId: z.uuid(),
    url: z.url(),
    fetchUrl: z.url(),
    kind: z.enum(sourceKinds),
    title: z.string(),
    academicYear: z.string(),
    audience: z.enum(audiences),
    requiresReview: z.boolean(),
    status: z.enum(sourceStatuses),
    consecutiveFailures: z.number().int().nonnegative(),
    lastFailureReason: z.string().nullable(),
    lastCheckedAt: z.iso.datetime().nullable(),
    lastSuccessAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict()
  .openapi("Source");

export const checkResultSchema = z
  .object({
    sourceId: z.uuid(),
    outcome: z.enum(checkOutcomes),
    versionId: z.uuid().nullable(),
    reason: z.string().nullable(),
  })
  .strict()
  .openapi("CheckResult");
