import type { Audience } from "./sources.types.js";
import { audiences } from "./sources.types.js";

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
