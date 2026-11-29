import { describe, expect, it } from "vitest";
import { visibleAudiences } from "../../src/sources/audience.js";

describe("visibleAudiences", () => {
  it("expands the declared audience without including broader sources", () => {
    expect(visibleAudiences("externo")).toEqual(["externo"]);
    expect(visibleAudiences("alumno")).toEqual(["externo", "alumno"]);
    expect(visibleAudiences("profesor")).toEqual([
      "externo",
      "alumno",
      "profesor",
    ]);
  });
});
