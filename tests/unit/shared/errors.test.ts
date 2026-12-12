import { describe, expect, it } from "vitest";
import { readErrorCode } from "../../../src/shared/errors.js";

describe("readErrorCode", () => {
  it("reads the code tag attached with Object.assign", () => {
    const error = Object.assign(new Error("saturated"), {
      code: "QUEUE_SATURATED",
    });

    expect(readErrorCode(error)).toBe("QUEUE_SATURATED");
  });

  it("reads the code of an Error subclass that declares it", () => {
    class TaggedError extends Error {
      readonly code = "QUESTION_INVALID";
    }

    expect(readErrorCode(new TaggedError("invalid"))).toBe("QUESTION_INVALID");
  });

  it("returns null when the thrown value has no code", () => {
    expect(readErrorCode(new Error("plain"))).toBeNull();
    expect(readErrorCode({ message: "plain" })).toBeNull();
  });

  it("returns null when the code is not a string", () => {
    expect(readErrorCode({ code: 42 })).toBeNull();
    expect(readErrorCode({ code: undefined })).toBeNull();
    expect(readErrorCode({ code: { nested: true } })).toBeNull();
  });

  it("returns null for values that are not records", () => {
    expect(readErrorCode(null)).toBeNull();
    expect(readErrorCode(undefined)).toBeNull();
    expect(readErrorCode("QUEUE_TIMEOUT")).toBeNull();
    expect(readErrorCode([{ code: "QUEUE_TIMEOUT" }])).toBeNull();
  });
});
