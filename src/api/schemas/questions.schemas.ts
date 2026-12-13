import { audiences } from "../../access/access.types.js";
import { relatedLinkSchema } from "./common.schemas.js";
import { z } from "./zod.js";

/** Most earlier turns a client may send; the service uses only the latest. */
export const MAX_HISTORY_TURNS = 10;

export const conversationTurnSchema = z
  .object({
    question: z.string().trim().min(1).max(1000),
    answer: z.string().max(4000).nullable(),
  })
  .strict()
  .openapi("ConversationTurn", {
    description:
      "Un turno anterior de la conversación. answer es null si ese turno terminó sin respuesta (not_found o ambiguous).",
  });

/** Body of POST /api/v1/questions and of the admin preview. */
export const questionRequestSchema = z
  .object({
    question: z
      .string()
      .transform((value) => value.trim().normalize("NFC"))
      .pipe(
        z
          .string()
          .min(1)
          .max(1000)
          .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value)),
      )
      // The generator documents the pipeline's input; restate the limits
      // that apply after trimming.
      .openapi({
        minLength: 1,
        maxLength: 1000,
        description:
          "Se recorta y normaliza (NFC); no admite caracteres de control.",
      }),
    audience: z.enum(audiences).default("guest"),
    history: z
      .array(conversationTurnSchema)
      .max(MAX_HISTORY_TURNS)
      .default([])
      .openapi({
        description:
          "Turnos anteriores de la misma conversación, del más antiguo al más reciente. Solo sirven para entender preguntas de seguimiento («¿y ese curso?»): la pregunta se reescribe para que se entienda sola y nunca se usan como fuente de la respuesta. Se usan los últimos RAG_HISTORY_TURNS (3 por defecto).",
      }),
  })
  .strict()
  .openapi("QuestionRequest");

export const citationSchema = z
  .object({
    documentId: z.string(),
    versionId: z.string(),
    documentTitle: z.string(),
    section: z.string().min(1),
    sectionPath: z.array(z.string().min(1)),
    academicYear: z.string(),
    excerpt: z.string(),
    sourceUrl: z.url(),
    links: z.array(relatedLinkSchema),
    checkedAt: z.iso.datetime(),
  })
  .strict()
  .openapi("Citation");

export const questionResponseSchema = z
  .object({
    status: z.enum(["found", "not_found", "ambiguous"]),
    answer: z.string().nullable(),
    citations: z.array(citationSchema),
    requestId: z.string(),
  })
  .strict()
  .openapi("QuestionResponse");
