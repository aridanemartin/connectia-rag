/** Guest consumer token shared by tests that do not exercise audience limits. */
export const TEST_GUEST_AUTH_TOKEN =
  "test-guest-token-with-at-least-32-characters";

/**
 * Environment entries for both consumer tokens. Legacy tests pass their single
 * token as the teacher token, which may declare any Audience.
 */
export function consumerTokenEnv(teacherToken: string) {
  return {
    GUEST_AUTH_TOKEN: TEST_GUEST_AUTH_TOKEN,
    TEACHER_AUTH_TOKEN: teacherToken,
  };
}
