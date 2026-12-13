import { describe, expect, it } from "vitest";
import {
  buildGroundingPrompt,
  groundingPromptIdentity,
  rewritePromptIdentity,
} from "../../../src/questions/prompt.js";

describe("grounding prompt identity", () => {
  it("pins the template hash to the declared version", () => {
    // If this fails, the prompt template changed. Bump
    // GROUNDING_PROMPT_VERSION in src/questions/prompt.ts and record the new
    // hash here, so every Trace says which prompt produced its answer.
    expect(groundingPromptIdentity()).toEqual({
      version: "v1",
      hash: "8c68f7b2ce07",
    });
  });

  it("hashes the template, not the date filled into it", () => {
    expect(buildGroundingPrompt("1 de enero de 2027")).not.toBe(
      buildGroundingPrompt("2 de enero de 2027"),
    );
    const first = groundingPromptIdentity();
    expect(groundingPromptIdentity()).toEqual(first);
  });
});

describe("rewrite prompt identity", () => {
  it("pins the template hash to the declared version", () => {
    // If this fails, the rewrite prompt changed. Bump
    // REWRITE_PROMPT_VERSION in src/questions/prompt.ts and record the new
    // hash here.
    expect(rewritePromptIdentity()).toEqual({
      version: "v1",
      hash: "d129dd619aab",
    });
  });
});
