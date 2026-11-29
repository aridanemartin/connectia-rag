import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { AppError } from "../errors.js";

const BEARER_PATTERN = /^Bearer (\S+)$/i;

/**
 * Authenticates an administration request exclusively against the dedicated
 * ADMIN_AUTH_TOKEN. Public token configuration and AUTH_DISABLED are ignored.
 */
export function authenticateAdmin(adminToken: string): RequestHandler {
  const expectedToken = Buffer.from(adminToken, "utf8");

  return (request, _response, next) => {
    const authorization = request.get("Authorization");
    const suppliedToken = authorization?.match(BEARER_PATTERN)?.[1];
    const suppliedBuffer = Buffer.from(suppliedToken ?? "", "utf8");
    const authenticated =
      suppliedBuffer.length === expectedToken.length &&
      timingSafeEqual(suppliedBuffer, expectedToken);

    if (!authenticated) {
      next(new AppError(401, "UNAUTHORIZED", "No autorizado."));
      return;
    }
    next();
  };
}
