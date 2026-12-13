import { readFileSync } from "node:fs";
import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from "@asteasolutions/zod-to-openapi";
import {
  questionRequestSchema,
  questionResponseSchema,
} from "./schemas/questions.schemas.js";
import {
  checkResultSchema,
  createSourceRequestSchema,
  sourceIdParamsSchema,
  sourceSchema,
  updateSourceRequestSchema,
} from "./schemas/sources.schemas.js";
import {
  chunkViewSchema,
  versionDiffSchema,
  versionIdParamsSchema,
  versionStateChangeSchema,
  versionSummarySchema,
} from "./schemas/versions.schemas.js";
import { z } from "./schemas/zod.js";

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
      description:
        "QUESTION_INVALID: pregunta o audiencia no válidas. QUESTION_HISTORY_INVALID: el historial no cumple los límites.",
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
