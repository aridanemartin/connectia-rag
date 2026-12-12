/**
 * Narrows `unknown` to a property bag so its members can be read without an
 * `as` cast: inside the branch each property is `unknown` and must still be
 * narrowed by the caller (usually with `typeof`).
 *
 * Deliberately based on `typeof`, not on the prototype: adapters read
 * properties off class instances (LangChain messages, `Error`s, undici
 * responses), which a plain-object check would reject. Arrays are excluded
 * because no caller means to treat one as a record of named properties.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
