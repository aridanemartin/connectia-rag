import { describe, expect, it } from "vitest";
import { visibleAudiences } from "../../src/sources/audience.js";

describe("visibleAudiences", () => {
  it("expands the declared audience without including broader sources", () => {
    expect(visibleAudiences("guest")).toEqual(["guest"]);
    expect(visibleAudiences("teacher")).toEqual(["guest", "teacher"]);
  });
});
