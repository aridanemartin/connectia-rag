import type { RequestHandler } from "express";
import {
  consumerTokens,
  resolveMaxAudience,
} from "../../access/consumer-tokens.js";
import type { AppConfig } from "../../config/config.types.js";
import { AppError } from "../errors.js";

const BEARER_PATTERN = /^Bearer (\S+)$/i;

/**
 * Authenticates a consumer by its bearer token (GUEST_AUTH_TOKEN or
 * TEACHER_AUTH_TOKEN) and records the token's maximum Audience on
 * `request.maxAudience`. AUTH_DISABLED never bypasses this check.
 *
 * @throws AppError 401 UNAUTHORIZED when no consumer token matches.
 */
export function authenticate(config: AppConfig): RequestHandler {
  const tokens = consumerTokens(config);

  return (request, _response, next) => {
    const authorization = request.get("Authorization");
    const suppliedToken = authorization?.match(BEARER_PATTERN)?.[1];
    const maxAudience = resolveMaxAudience(tokens, suppliedToken);

    if (maxAudience === undefined) {
      next(new AppError(401, "UNAUTHORIZED", "No autorizado."));
      return;
    }

    request.maxAudience = maxAudience;
    next();
  };
}
