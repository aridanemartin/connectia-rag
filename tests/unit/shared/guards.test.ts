import { describe, expect, it } from "vitest";
import { isRecord } from "../../../src/shared/guards.js";

describe("isRecord", () => {
  it("accepts plain objects, including empty and nested ones", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ code: "QUEUE_TIMEOUT" })).toBe(true);
    expect(isRecord({ nested: { deep: 1 } })).toBe(true);
  });

  it("rejects null and undefined", () => {
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
  });

  it("rejects primitives", () => {
    expect(isRecord("QUEUE_TIMEOUT")).toBe(false);
    expect(isRecord(0)).toBe(false);
    expect(isRecord(false)).toBe(false);
    expect(isRecord(10n)).toBe(false);
    expect(isRecord(Symbol("code"))).toBe(false);
  });

  it("rejects arrays", () => {
    expect(isRecord([])).toBe(false);
    expect(isRecord([{ code: "QUEUE_TIMEOUT" }])).toBe(false);
  });

  it("rejects functions", () => {
    expect(isRecord(() => undefined)).toBe(false);
  });

  it("accepts class instances, which is why it is not a plain-object check", () => {
    class TaggedError extends Error {
      readonly code = "QUEUE_SATURATED";
    }

    expect(isRecord(new TaggedError("saturated"))).toBe(true);
  });

  it("narrows unknown so callers can read properties without casting", () => {
    const value: unknown = { code: "QUEUE_TIMEOUT" };
    if (!isRecord(value)) throw new Error("expected a record");

    expect(typeof value.code).toBe("string");
    expect(value.missing).toBeUndefined();
  });
});
