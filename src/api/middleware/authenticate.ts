import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import type { AppConfig } from "../../config/env.js";
import type { Audience } from "../../sources/sources.types.js";
import type { ConsumerToken } from "../api.types.js";
import { AppError } from "../errors.js";

const BEARER_PATTERN = /^Bearer (\S+)$/i;

function matchesToken(supplied: Buffer, expected: Buffer): boolean {
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

/**
 * Authenticates a consumer by its bearer token (GUEST_AUTH_TOKEN or
 * TEACHER_AUTH_TOKEN) and records the token's maximum Audience on
 * `request.maxAudience`. Every token is compared so the response time does not
 * reveal which one matched. AUTH_DISABLED never bypasses this check.
 *
 * @throws AppError 401 UNAUTHORIZED when no consumer token matches.
 */
export function authenticate(config: AppConfig): RequestHandler {
  const consumerTokens: ConsumerToken[] = [
    {
      token: Buffer.from(config.GUEST_AUTH_TOKEN, "utf8"),
      maxAudience: "guest",
    },
    {
      token: Buffer.from(config.TEACHER_AUTH_TOKEN, "utf8"),
      maxAudience: "teacher",
    },
  ];

  return (request, _response, next) => {
    const authorization = request.get("Authorization");
    const suppliedToken = authorization?.match(BEARER_PATTERN)?.[1];
    const suppliedBuffer = Buffer.from(suppliedToken ?? "", "utf8");

    let maxAudience: Audience | undefined;
    for (const consumer of consumerTokens) {
      if (matchesToken(suppliedBuffer, consumer.token)) {
        maxAudience = consumer.maxAudience;
      }
    }

    if (maxAudience === undefined) {
      next(new AppError(401, "UNAUTHORIZED", "No autorizado."));
      return;
    }

    request.maxAudience = maxAudience;
    next();
  };
}
