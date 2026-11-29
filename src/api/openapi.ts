import { readFileSync } from "node:fs";
import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { audiences } from "../sources/sources.types.js";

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
      audience: z.enum(audiences).default("externo"),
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
    429: {
      description: "Cola de generación saturada.",
    },
  },
});

openApiRegistry.registerPath({
  method: "post",
  path: "/api/v1/documents/{documentId}/versions/{versionId}/preview",
  responses: {
    200: {
      description: "Previsualización de una versión candidata.",
    },
    409: {
      description: "La versión no se puede previsualizar.",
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
    window.ui = SwaggerUIBundle({
      spec: ${serializedDocument},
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
