import pino from "pino";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../src/api/app.js";
import { loadConfig } from "../../../src/config/env.js";
import type { LifecycleReader } from "../../../src/documents/document.types.js";
import type { Audience } from "../../../src/sources/sources.types.js";

const GUEST_AUTH_TOKEN = "test-guest-token-with-at-least-32-characters";
const TEACHER_AUTH_TOKEN = "test-teacher-token-with-at-least-32-characters";
const ADMIN_AUTH_TOKEN = "test-admin-token-with-at-least-32-characters";
const silentLogger = pino({ level: "silent" });

function buildApp() {
  const allowedActiveVersions = vi.fn((audience: Audience) => [
    `version-for-${audience}`,
  ]);
  const lifecycle: LifecycleReader = {
    activate: vi.fn(),
    archive: vi.fn(),
    allowedActiveVersions,
    allowedPreviewVersions: vi.fn(() => []),
  };
  const ask = vi.fn(async () => ({
    status: "not_found" as const,
    answer: null,
    citations: [],
  }));
  const app = createApp({
    config: loadConfig({ GUEST_AUTH_TOKEN, TEACHER_AUTH_TOKEN }),
    logger: silentLogger,
    lifecycle,
    questionService: { ask } as never,
  });
  return { app, allowedActiveVersions, ask };
}

function ask(token: string, body: Record<string, unknown>) {
  const { app, allowedActiveVersions, ask: askSpy } = buildApp();
  const pending = request(app)
    .post("/api/v1/questions")
    .set("Authorization", `Bearer ${token}`)
    .send({ question: "¿Cuándo es la matrícula?", ...body });
  return { pending, allowedActiveVersions, askSpy };
}

describe("consumer token configuration", () => {
  it("requires both consumer tokens", () => {
    expect(() => loadConfig({ GUEST_AUTH_TOKEN })).toThrow(
      /TEACHER_AUTH_TOKEN/,
    );
    expect(() => loadConfig({ TEACHER_AUTH_TOKEN })).toThrow(
      /GUEST_AUTH_TOKEN/,
    );
  });

  it("rejects a teacher token equal to the guest token", () => {
    expect(() =>
      loadConfig({
        GUEST_AUTH_TOKEN,
        TEACHER_AUTH_TOKEN: GUEST_AUTH_TOKEN,
      }),
    ).toThrow(/TEACHER_AUTH_TOKEN debe ser distinto de GUEST_AUTH_TOKEN/);
  });

  it("rejects an admin token equal to either consumer token", () => {
    for (const reused of [GUEST_AUTH_TOKEN, TEACHER_AUTH_TOKEN]) {
      expect(() =>
        loadConfig({
          GUEST_AUTH_TOKEN,
          TEACHER_AUTH_TOKEN,
          ADMIN_AUTH_TOKEN: reused,
        }),
      ).toThrow(/ADMIN_AUTH_TOKEN debe ser distinto/);
    }
  });

  it("accepts three distinct tokens", () => {
    const config = loadConfig({
      GUEST_AUTH_TOKEN,
      TEACHER_AUTH_TOKEN,
      ADMIN_AUTH_TOKEN,
    });
    expect(config.GUEST_AUTH_TOKEN).toBe(GUEST_AUTH_TOKEN);
    expect(config.TEACHER_AUTH_TOKEN).toBe(TEACHER_AUTH_TOKEN);
  });
});

describe("audience limited by consumer token", () => {
  it("lets the guest token ask as guest", async () => {
    const { pending, allowedActiveVersions } = ask(GUEST_AUTH_TOKEN, {
      audience: "guest",
    });
    const response = await pending;

    expect(response.status).toBe(200);
    expect(allowedActiveVersions).toHaveBeenCalledWith("guest");
  });

  it("treats an omitted audience as guest for the guest token", async () => {
    const { pending, allowedActiveVersions } = ask(GUEST_AUTH_TOKEN, {});
    const response = await pending;

    expect(response.status).toBe(200);
    expect(allowedActiveVersions).toHaveBeenCalledWith("guest");
  });

  it("rejects the guest token asking as teacher without asking the model", async () => {
    const { pending, allowedActiveVersions, askSpy } = ask(GUEST_AUTH_TOKEN, {
      audience: "teacher",
    });
    const response = await pending;

    expect(response.status).toBe(403);
    expect(response.body.error).toMatchObject({
      code: "AUDIENCE_NOT_ALLOWED",
      message: "La Audiencia solicitada supera la permitida para este token.",
    });
    expect(allowedActiveVersions).not.toHaveBeenCalled();
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("lets the teacher token ask as teacher", async () => {
    const { pending, allowedActiveVersions } = ask(TEACHER_AUTH_TOKEN, {
      audience: "teacher",
    });
    const response = await pending;

    expect(response.status).toBe(200);
    expect(allowedActiveVersions).toHaveBeenCalledWith("teacher");
  });

  it("lets the teacher token ask as guest", async () => {
    const { pending, allowedActiveVersions } = ask(TEACHER_AUTH_TOKEN, {
      audience: "guest",
    });
    const response = await pending;

    expect(response.status).toBe(200);
    expect(allowedActiveVersions).toHaveBeenCalledWith("guest");
  });

  it("rejects the admin token on the question endpoint", async () => {
    const app = createApp({
      config: loadConfig({
        GUEST_AUTH_TOKEN,
        TEACHER_AUTH_TOKEN,
        ADMIN_AUTH_TOKEN,
      }),
      logger: silentLogger,
    });
    const response = await request(app)
      .post("/api/v1/questions")
      .set("Authorization", `Bearer ${ADMIN_AUTH_TOKEN}`)
      .send({ question: "¿Cuándo es la matrícula?" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("lets both consumer tokens read the API documentation", async () => {
    for (const token of [GUEST_AUTH_TOKEN, TEACHER_AUTH_TOKEN]) {
      const { app } = buildApp();
      const response = await request(app)
        .get("/openapi.json")
        .set("Authorization", `Bearer ${token}`);
      expect(response.status).toBe(200);
    }
  });

  it("documents the 403 response of the question endpoint", async () => {
    const { app } = buildApp();
    const response = await request(app)
      .get("/openapi.json")
      .set("Authorization", `Bearer ${GUEST_AUTH_TOKEN}`);

    const responses = response.body.paths["/api/v1/questions"].post.responses;
    expect(responses["403"].description).toMatch(/Audiencia/);
  });
});
