import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import express from "express";
import pino from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../../src/api/app.js";
import { loadConfig } from "../../../src/config/env.js";
import { consumerTokenEnv } from "../../support/consumer-tokens.js";

const AUTH_TOKEN = "test-auth-token-with-at-least-32-characters";
const config = loadConfig(consumerTokenEnv(AUTH_TOKEN));
const silentLogger = pino({ level: "silent" });

function buildApp() {
  return createApp({ config, logger: silentLogger });
}

describe("HTTP boundary", () => {
  it("rejects a protected route without a bearer token", async () => {
    const response = await request(buildApp()).get("/api/v1/test-protected");

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({
      code: "UNAUTHORIZED",
      message: "No autorizado.",
    });
    expect(response.body.error.requestId).toBe(
      response.headers["x-request-id"],
    );
  });

  it("requires bearer authentication even when AUTH_DISABLED is true", async () => {
    const authDisabledConfig = loadConfig({
      ...consumerTokenEnv(AUTH_TOKEN),
      AUTH_DISABLED: "true",
    });

    const response = await request(
      createApp({ config: authDisabledConfig, logger: silentLogger }),
    ).get("/api/v1/test-protected");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("accepts the configured bearer token and rejects a wrong token", async () => {
    const wrongResponse = await request(buildApp())
      .get("/api/v1/test-protected")
      .set("Authorization", `Bearer ${"x".repeat(AUTH_TOKEN.length)}`);
    const validResponse = await request(buildApp())
      .get("/api/v1/test-protected")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(wrongResponse.status).toBe(401);
    expect(wrongResponse.body.error.code).toBe("UNAUTHORIZED");
    expect(validResponse.status).toBe(404);
  });

  it("serves liveness and documentation without a bearer token", async () => {
    const healthResponse = await request(buildApp()).get("/health/live");
    const documentResponse = await request(buildApp()).get("/openapi.json");
    const docsResponse = await request(buildApp()).get("/docs/");
    const bareDocsResponse = await request(buildApp()).get("/docs");

    expect(healthResponse.status).toBe(200);
    expect(documentResponse.status).toBe(200);
    expect(docsResponse.status).toBe(200);
    expect(bareDocsResponse.status).toBe(200);
  });

  it("still protects the operations the public documentation describes", async () => {
    const response = await request(buildApp())
      .post("/api/v1/questions")
      .send({ question: "¿Cuándo es la matrícula?" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("publishes the canonical OpenAPI document", async () => {
    const response = await request(buildApp())
      .get("/openapi.json")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.body.info.title).toBe("Connectia RAG API");
    expect(response.body.components.securitySchemes.bearerAuth).toEqual({
      type: "http",
      scheme: "bearer",
    });
  });

  it("serves Swagger UI", async () => {
    const response = await request(buildApp())
      .get("/docs/")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.type).toBe("text/html");
  });

  it("serves Swagger UI without browser subresource requests", async () => {
    const response = await request(buildApp())
      .get("/docs/")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);
    const subresourceUrls = Array.from(
      response.text.matchAll(
        /<(?:script|link)\s+[^>]*(?:src|href)=["']([^"']+)["'][^>]*>/gi,
      ),
      (match) => match[1],
    );

    expect(response.status).toBe(200);
    expect(response.text).toContain("SwaggerUIBundle({");
    expect(response.text).toContain("Connectia RAG API");
    expect(subresourceUrls).toEqual([]);
  });

  it("points Swagger UI requests at the path prefix it is served under", async () => {
    const response = await request(buildApp())
      .get("/docs/")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);
    const derive = response.text.match(
      /const apiBase = (window\.location\.pathname[^;]+);/,
    )?.[1];

    expect(
      derive,
      "Swagger UI must derive apiBase from its path",
    ).toBeDefined();
    const apiBaseFor = (pathname: string) =>
      new Function("window", `return ${derive};`)({ location: { pathname } });
    expect(apiBaseFor("/rag/docs/")).toBe("/rag");
    expect(apiBaseFor("/rag/docs")).toBe("/rag");
    expect(apiBaseFor("/docs/")).toBe("/");
    expect(response.text).toContain("spec.servers = [{ url: apiBase }]");
  });

  it("POST /api/v1/indexing/jobs returns 404", async () => {
    const response = await request(buildApp())
      .post("/api/v1/indexing/jobs")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`)
      .field("documentId", randomUUID());

    expect(response.status).toBe(404);
    expect(response.body.error).toMatchObject({ code: "NOT_FOUND" });
  });

  it("echoes a valid request ID", async () => {
    const requestId = randomUUID();

    const response = await request(buildApp())
      .get("/api/v1/test-protected")
      .set("X-Request-Id", requestId);

    expect(response.headers["x-request-id"]).toBe(requestId);
    expect(response.body.error.requestId).toBe(requestId);
  });

  it("replaces an invalid request ID with a generated UUID", async () => {
    const response = await request(buildApp())
      .get("/api/v1/test-protected")
      .set("X-Request-Id", "not-a-uuid");

    expect(response.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(response.body.error.requestId).toBe(
      response.headers["x-request-id"],
    );
  });

  it("does not write authorization headers or tokens to request logs", async () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const logger = pino(stream);

    await request(createApp({ config, logger }))
      .get("/openapi.json")
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    const logs = chunks.join("");
    expect(logs).not.toContain(AUTH_TOKEN);
    expect(logs.toLowerCase()).not.toContain("authorization");
  });

  it("does not write query-string secrets to request logs", async () => {
    const querySecret = "query-secret-that-must-not-be-logged";
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const logger = pino(stream);

    await request(createApp({ config, logger }))
      .get(`/openapi.json?token=${querySecret}`)
      .set("Authorization", `Bearer ${AUTH_TOKEN}`);

    expect(chunks.join("")).not.toContain(querySecret);
  });

  it("returns safe AppError details through the HTTP envelope", async () => {
    const [{ AppError }, { errorHandler }, { requestId }] = await Promise.all([
      import("../../../src/api/errors.js"),
      import("../../../src/api/middleware/error-handler.js"),
      import("../../../src/api/middleware/request-id.js"),
    ]);
    const app = express();
    app.use(requestId);
    app.get("/validation-error", () => {
      throw new AppError(422, "VALIDATION_ERROR", "Solicitud no válida.", [
        { field: "question" },
      ]);
    });
    app.use(errorHandler);

    const response = await request(app).get("/validation-error");

    expect(response.status).toBe(422);
    expect(response.body.error).toEqual({
      code: "VALIDATION_ERROR",
      message: "Solicitud no válida.",
      requestId: response.headers["x-request-id"],
      details: [{ field: "question" }],
    });
  });

  it("sanitizes unexpected errors without exposing stack traces", async () => {
    const [{ errorHandler }, { requestId }] = await Promise.all([
      import("../../../src/api/middleware/error-handler.js"),
      import("../../../src/api/middleware/request-id.js"),
    ]);
    const app = express();
    app.use(requestId);
    app.get("/unexpected-error", () => {
      throw new Error("sensitive implementation detail");
    });
    app.use(errorHandler);

    const response = await request(app).get("/unexpected-error");

    expect(response.status).toBe(500);
    expect(response.body.error).toEqual({
      code: "INTERNAL_ERROR",
      message: "Ha ocurrido un error interno.",
      requestId: response.headers["x-request-id"],
    });
    expect(JSON.stringify(response.body)).not.toContain(
      "sensitive implementation detail",
    );
    expect(JSON.stringify(response.body)).not.toContain("stack");
  });

  it("logs the real cause of an unexpected error, not only its status", async () => {
    // Without it, pino-http logs a synthetic "failed with status code 500"
    // and the cause of an INTERNAL_ERROR is lost (seen under load testing).
    const [{ errorHandler }, { requestId }, { pinoHttp }] = await Promise.all([
      import("../../../src/api/middleware/error-handler.js"),
      import("../../../src/api/middleware/request-id.js"),
      import("pino-http"),
    ]);
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const app = express();
    app.use(requestId);
    app.use(pinoHttp({ logger: pino(stream) }));
    app.get("/unexpected-error", () => {
      throw new Error("ollama stream closed early");
    });
    app.use(errorHandler);

    const response = await request(app).get("/unexpected-error");

    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("ollama stream");
    const logged = chunks
      .map(
        (line) =>
          JSON.parse(line) as { err?: { message?: string; stack?: string } },
      )
      .find((line) => line.err !== undefined);
    expect(logged?.err?.message).toBe("ollama stream closed early");
    expect(logged?.err?.stack).toContain("ollama stream closed early");
  });

  it("keeps the synthetic log error for an expected AppError", async () => {
    // A 4xx AppError is part of the contract and must not be logged as a failure.
    const [{ AppError }, { errorHandler }, { requestId }, { pinoHttp }] =
      await Promise.all([
        import("../../../src/api/errors.js"),
        import("../../../src/api/middleware/error-handler.js"),
        import("../../../src/api/middleware/request-id.js"),
        import("pino-http"),
      ]);
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const app = express();
    app.use(requestId);
    app.use(pinoHttp({ logger: pino(stream) }));
    app.get("/saturated", () => {
      throw new AppError(429, "QUEUE_SATURATED", "Saturada.");
    });
    app.use(errorHandler);

    await request(app).get("/saturated");

    expect(chunks.join("")).not.toContain('"err"');
  });
});
