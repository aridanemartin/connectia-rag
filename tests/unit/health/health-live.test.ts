import pino from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../../src/api/app.js";
import { loadConfig } from "../../../src/config/env.js";
import { consumerTokenEnv } from "../../support/consumer-tokens.js";

describe("GET /health/live", () => {
  it("returns liveness without authentication", async () => {
    const app = createApp({
      config: loadConfig({
        ...consumerTokenEnv("test-auth-token-with-at-least-32-characters"),
      }),
      logger: pino({ level: "silent" }),
    });

    const response = await request(app).get("/health/live");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });
});
