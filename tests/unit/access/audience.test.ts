import { describe, expect, it } from "vitest";
import {
  isAudienceAllowed,
  visibleAudiences,
} from "../../../src/access/audience.js";

describe("visibleAudiences", () => {
  it("expands the declared audience without including broader sources", () => {
    expect(visibleAudiences("guest")).toEqual(["guest"]);
    expect(visibleAudiences("teacher")).toEqual(["guest", "teacher"]);
  });
});

describe("isAudienceAllowed", () => {
  it("allows any audience up to the maximum and nothing above it", () => {
    expect(isAudienceAllowed("guest", "guest")).toBe(true);
    expect(isAudienceAllowed("teacher", "guest")).toBe(false);
    expect(isAudienceAllowed("guest", "teacher")).toBe(true);
    expect(isAudienceAllowed("teacher", "teacher")).toBe(true);
  });
});
