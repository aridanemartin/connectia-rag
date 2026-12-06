import { readFileSync } from "node:fs";
import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { audiences } from "../access/access.types.js";
import { documentVersionStates } from "../documents/document.types.js";
import {
  checkOutcomes,
  sourceKinds,
  sourceStatuses,
} from "../sources/sources.types.js";

extendZodWithOpenApi(z);

const swaggerUiCss = readFileSync(
  new URL(import.meta.resolve("swagger-ui-dist/swagger-ui.css")),
  "utf8",
).replace(/\/\*# sourceMappingURL=.*?\*\//g, "");
const swaggerUiBundle = readFileSync(
  new URL(import.meta.resolve("swagger-ui-dist/swagger-ui-bundle.js")),
  "utf8",
);
const swaggerUiStandalonePreset = readFileSync(
  new URL(
    import.meta.resolve("swagger-ui-dist/swagger-ui-standalone-preset.js"),
  ),
  "utf8",
);

export const openApiRegistry = new OpenAPIRegistry();

openApiRegistry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
});
openApiRegistry.registerComponent("securitySchemes", "adminBearerAuth", {
  type: "http",
  scheme: "bearer",
});

const relatedLinkSchema = openApiRegistry.register(
  "RelatedLink",
  z
    .object({
      text: z.string(),
      url: z.url(),
    })
    .strict(),
);

const citationSchema = openApiRegistry.register(
  "Citation",
  z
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
    .strict(),
);

const questionRequestSchema = openApiRegistry.register(
  "QuestionRequest",
  z
    .object({
      question: z.string().min(1).max(1000),
      audience: z.enum(audiences).default("guest"),
    })
    .strict(),
);

const questionResponseSchema = openApiRegistry.register(
  "QuestionResponse",
  z
    .object({
      status: z.enum(["found", "not_found", "ambiguous"]),
      answer: z.string().nullable(),
      citations: z.array(citationSchema),
      requestId: z.string(),
    })
    .strict(),
);

const sourceSchema = openApiRegistry.register(
  "Source",
  z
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
    .strict(),
);
const createSourceRequestSchema = openApiRegistry.register(
  "CreateSourceRequest",
  z
    .object({
      url: z.url(),
      title: z.string().min(1),
      academicYear: z.string().regex(/^\d{4}-\d{4}$/u),
      audience: z.enum(audiences),
      requiresReview: z.boolean().default(false),
    })
    .strict(),
);
const updateSourceRequestSchema = openApiRegistry.register(
  "UpdateSourceRequest",
  z
    .object({
      url: z.url().optional(),
      title: z.string().min(1).optional(),
      academicYear: z
        .string()
        .regex(/^\d{4}-\d{4}$/u)
        .optional(),
      audience: z.enum(audiences).optional(),
      requiresReview: z.boolean().optional(),
    })
    .strict(),
);
const checkResultSchema = openApiRegistry.register(
  "CheckResult",
  z
    .object({
      sourceId: z.uuid(),
      outcome: z.enum(checkOutcomes),
      versionId: z.uuid().nullable(),
      reason: z.string().nullable(),
    })
    .strict(),
);
const sourceIdParamsSchema = z.object({ sourceId: z.uuid() }).strict();
const versionIdParamsSchema = z.object({ versionId: z.uuid() }).strict();
const versionWarningSchema = z
  .object({
    code: z.enum([
      "IMAGE_ONLY_SECTION",
      "NO_SECTIONS",
      "TEXT_SHRANK",
      "ACADEMIC_YEAR_MISMATCH",
      "REVIEW_REQUIRED",
    ]),
    message: z.string(),
    section: z.string().nullable(),
  })
  .strict();
const versionSummarySchema = openApiRegistry.register(
  "VersionSummary",
  z
    .object({
      versionId: z.uuid(),
      state: z.enum(documentVersionStates),
      academicYear: z.string(),
      contentHash: z.string(),
      textLength: z.number().int().nonnegative(),
      warnings: z.array(versionWarningSchema),
      createdAt: z.iso.datetime(),
    })
    .strict(),
);
const chunkViewSchema = openApiRegistry.register(
  "ChunkView",
  z
    .object({
      chunkIndex: z.number().int().nonnegative(),
      section: z.string(),
      sectionPath: z.array(z.string()),
      characters: z.number().int().nonnegative(),
      text: z.string(),
      links: z.array(relatedLinkSchema),
    })
    .strict(),
);
const changedChunkSchema = z
  .object({ before: chunkViewSchema, after: chunkViewSchema })
  .strict();
const versionDiffSchema = openApiRegistry.register(
  "VersionDiff",
  z
    .object({
      againstVersionId: z.uuid().nullable(),
      added: z.array(chunkViewSchema),
      removed: z.array(chunkViewSchema),
      changed: z.array(changedChunkSchema),
      unchangedCount: z.number().int().nonnegative(),
    })
    .strict(),
);
const versionStateChangeSchema = openApiRegistry.register(
  "VersionStateChange",
  z
    .object({
      documentId: z.uuid(),
      versionId: z.uuid(),
      state: z.enum(documentVersionStates),
    })
    .strict(),
);

openApiRegistry.registerPath({
  method: "get",
  path: "/health/live",
  security: [],
  responses: {
    200: {
      description: "El proceso de la API está activo.",
    },
  },
});

openApiRegistry.registerPath({
  method: "post",
  path: "/api/v1/admin/sources",
  security: [{ adminBearerAuth: [] }],
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: createSourceRequestSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Fuente registrada.",
      content: { "application/json": { schema: sourceSchema } },
    },
    400: { description: "Datos o URL de Fuente no válidos." },
    409: { description: "La Fuente ya está registrada." },
  },
});
openApiRegistry.registerPath({
  method: "get",
  path: "/api/v1/admin/sources",
  security: [{ adminBearerAuth: [] }],
  responses: {
    200: {
      description: "Fuentes registradas.",
      content: { "application/json": { schema: z.array(sourceSchema) } },
    },
  },
});
openApiRegistry.registerPath({
  method: "get",
  path: "/api/v1/admin/sources/{sourceId}",
  security: [{ adminBearerAuth: [] }],
  request: { params: sourceIdParamsSchema },
  responses: {
    200: {
      description: "Detalle de una Fuente.",
      content: { "application/json": { schema: sourceSchema } },
    },
    404: { description: "Fuente no encontrada." },
  },
});
openApiRegistry.registerPath({
  method: "patch",
  path: "/api/v1/admin/sources/{sourceId}",
  security: [{ adminBearerAuth: [] }],
  request: {
    params: sourceIdParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: updateSourceRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Fuente actualizada.",
      content: { "application/json": { schema: sourceSchema } },
    },
    400: { description: "Datos o URL de Fuente no válidos." },
    404: { description: "Fuente no encontrada." },
    409: { description: "La URL normalizada ya está registrada." },
  },
});
openApiRegistry.registerPath({
  method: "delete",
  path: "/api/v1/admin/sources/{sourceId}",
  security: [{ adminBearerAuth: [] }],
  request: { params: sourceIdParamsSchema },
  responses: {
    204: { description: "Fuente eliminada y Versiones archivadas." },
    404: { description: "Fuente no encontrada." },
  },
});
openApiRegistry.registerPath({
  method: "post",
  path: "/api/v1/admin/sources/{sourceId}/check",
  security: [{ adminBearerAuth: [] }],
  request: { params: sourceIdParamsSchema },
  responses: {
    200: {
      description: "Resultado de la Comprobación síncrona.",
      content: { "application/json": { schema: checkResultSchema } },
    },
    404: { description: "Fuente no encontrada." },
  },
});

openApiRegistry.registerPath({
  method: "get",
  path: "/api/v1/admin/sources/{sourceId}/versions",
  security: [{ adminBearerAuth: [] }],
  request: { params: sourceIdParamsSchema },
  responses: {
    200: {
      description: "Versiones de una Fuente.",
      content: {
        "application/json": { schema: z.array(versionSummarySchema) },
      },
    },
    404: { description: "Fuente no encontrada." },
  },
});
openApiRegistry.registerPath({
  method: "get",
  path: "/api/v1/admin/versions/{versionId}/chunks",
  security: [{ adminBearerAuth: [] }],
  request: { params: versionIdParamsSchema },
  responses: {
    200: {
      description: "Fragmentos indexados de una Versión.",
      content: { "application/json": { schema: z.array(chunkViewSchema) } },
    },
    404: { description: "Versión no encontrada." },
  },
});
openApiRegistry.registerPath({
  method: "get",
  path: "/api/v1/admin/versions/{versionId}/diff",
  security: [{ adminBearerAuth: [] }],
  request: { params: versionIdParamsSchema },
  responses: {
    200: {
      description: "Comparación de una candidata con la Versión activa.",
      content: { "application/json": { schema: versionDiffSchema } },
    },
    404: { description: "Versión no encontrada." },
  },
});
openApiRegistry.registerPath({
  method: "post",
  path: "/api/v1/admin/versions/{versionId}/activate",
  security: [{ adminBearerAuth: [] }],
  request: { params: versionIdParamsSchema },
  responses: {
    200: {
      description: "Versión activada.",
      content: { "application/json": { schema: versionStateChangeSchema } },
    },
    404: { description: "Versión no encontrada." },
    409: { description: "La Versión no está READY." },
  },
});
openApiRegistry.registerPath({
  method: "post",
  path: "/api/v1/admin/versions/{versionId}/archive",
  security: [{ adminBearerAuth: [] }],
  request: { params: versionIdParamsSchema },
  responses: {
    200: {
      description: "Versión archivada.",
      content: { "application/json": { schema: versionStateChangeSchema } },
    },
    404: { description: "Versión no encontrada." },
  },
});
openApiRegistry.registerPath({
  method: "post",
  path: "/api/v1/admin/versions/{versionId}/preview",
  security: [{ adminBearerAuth: [] }],
  request: {
    params: versionIdParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: questionRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Respuesta usando la Versión candidata.",
      content: { "application/json": { schema: questionResponseSchema } },
    },
    404: { description: "Versión no encontrada." },
    409: { description: "La Versión no se puede previsualizar." },
    429: { description: "Cola de generación saturada." },
  },
});

openApiRegistry.registerPath({
  method: "post",
  path: "/api/v1/questions",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: questionRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Respuesta fundamentada con citas.",
      content: {
        "application/json": {
          schema: questionResponseSchema,
        },
      },
    },
    400: {
      description: "Pregunta no válida.",
    },
    401: {
      description: "Falta el Token de consumidor o no es válido.",
    },
    403: {
      description:
        "AUDIENCE_NOT_ALLOWED: la Audiencia solicitada supera la permitida para este Token de consumidor.",
    },
    429: {
      description: "Cola de generación saturada.",
    },
  },
});

export function createOpenApiDocument() {
  const generator = new OpenApiGeneratorV31(openApiRegistry.definitions);

  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "Connectia RAG API",
      version: "1.0.0",
    },
    security: [{ bearerAuth: [] }],
  });
}

export function createSwaggerUiHtml(
  document: ReturnType<typeof createOpenApiDocument>,
): string {
  const serializedDocument = JSON.stringify(document)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connectia RAG API</title>
  <style>${swaggerUiCss}</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script>${swaggerUiBundle}</script>
  <script>${swaggerUiStandalonePreset}</script>
  <script>
    const spec = ${serializedDocument};
    const apiBase = window.location.pathname.replace(/\\/docs\\/?$/, "") || "/";
    spec.servers = [{ url: apiBase }];
    window.ui = SwaggerUIBundle({
      spec,
      dom_id: "#swagger-ui",
      deepLinking: true,
      validatorUrl: null,
      presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
      layout: "StandaloneLayout"
    });
  </script>
</body>
</html>`;
}
