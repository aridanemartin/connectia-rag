import type { Audience } from "../sources/sources.types.js";
import { audiences } from "../sources/sources.types.js";

/**
 * Returns the audiences visible to a caller, from most public to the declared
 * audience. A guest never sees sources intended for teachers.
 */
export function visibleAudiences(audience: Audience): Audience[] {
  if (audience === "teacher") {
    return [...audiences];
  }
  return ["guest"];
}

/**
 * Whether a caller whose consumer token allows up to `maximum` may declare
 * `requested`. Audiences are ordered from most public to most restricted.
 */
export function isAudienceAllowed(
  requested: Audience,
  maximum: Audience,
): boolean {
  return audiences.indexOf(requested) <= audiences.indexOf(maximum);
}
