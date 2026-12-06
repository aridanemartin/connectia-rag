import { timingSafeEqual } from "node:crypto";
import type {
  Audience,
  ConsumerToken,
  ConsumerTokenSecrets,
} from "./access.types.js";

/** Builds the Tokens de consumidor with their Audiencia máxima. */
export function consumerTokens(secrets: ConsumerTokenSecrets): ConsumerToken[] {
  return [
    {
      token: Buffer.from(secrets.GUEST_AUTH_TOKEN, "utf8"),
      maxAudience: "guest",
    },
    {
      token: Buffer.from(secrets.TEACHER_AUTH_TOKEN, "utf8"),
      maxAudience: "teacher",
    },
  ];
}

function matchesToken(supplied: Buffer, expected: Buffer): boolean {
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

/**
 * Returns the Audiencia máxima of the Token de consumidor that matches
 * `supplied`, or undefined when none does. Every token is compared so the
 * response time does not reveal which one matched.
 */
export function resolveMaxAudience(
  tokens: readonly ConsumerToken[],
  supplied: string | undefined,
): Audience | undefined {
  const suppliedBuffer = Buffer.from(supplied ?? "", "utf8");
  let maxAudience: Audience | undefined;
  for (const consumer of tokens) {
    if (matchesToken(suppliedBuffer, consumer.token)) {
      maxAudience = consumer.maxAudience;
    }
  }
  return maxAudience;
}
