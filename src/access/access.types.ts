import type { AppConfig } from "../config/config.types.js";

export const audiences = ["guest", "teacher"] as const;
/** Minimum profile allowed to receive answers grounded on a Fuente. */
export type Audience = (typeof audiences)[number];

/** A Token de consumidor and the Audiencia máxima it may declare. */
export interface ConsumerToken {
  token: Buffer;
  maxAudience: Audience;
}

/** Configured secrets of the Tokens de consumidor. */
export type ConsumerTokenSecrets = Pick<
  AppConfig,
  "GUEST_AUTH_TOKEN" | "TEACHER_AUTH_TOKEN"
>;
