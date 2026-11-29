import type { Audience } from "./sources.types.js";
import { audiences } from "./sources.types.js";

/**
 * Returns the audiences visible to a caller, from most public to the declared
 * audience. Narrower audiences never expose sources intended for broader ones.
 */
export function visibleAudiences(audience: Audience): Audience[] {
  if (audience === "profesor") {
    return [...audiences];
  }
  if (audience === "alumno") {
    return ["externo", "alumno"];
  }
  return ["externo"];
}
