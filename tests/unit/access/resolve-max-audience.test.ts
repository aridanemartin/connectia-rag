import { describe, expect, it } from "vitest";
import {
  consumerTokens,
  resolveMaxAudience,
} from "../../../src/access/consumer-tokens.js";

const tokens = consumerTokens({
  GUEST_AUTH_TOKEN: "guest-token-with-at-least-32-characters",
  TEACHER_AUTH_TOKEN: "teacher-token-with-at-least-32-characters",
});

describe("resolveMaxAudience", () => {
  it("returns the Audiencia máxima of the matching Token de consumidor", () => {
    expect(
      resolveMaxAudience(tokens, "guest-token-with-at-least-32-characters"),
    ).toBe("guest");
    expect(
      resolveMaxAudience(tokens, "teacher-token-with-at-least-32-characters"),
    ).toBe("teacher");
  });

  it("returns undefined for a missing or unknown token", () => {
    expect(resolveMaxAudience(tokens, undefined)).toBeUndefined();
    expect(resolveMaxAudience(tokens, "")).toBeUndefined();
    expect(resolveMaxAudience(tokens, "another-token")).toBeUndefined();
  });
});
