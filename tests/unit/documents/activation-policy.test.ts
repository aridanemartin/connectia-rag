import { describe, expect, it } from "vitest";
import { detectAcademicYear } from "../../../src/documents/academic-year.js";
import { evaluateActivation } from "../../../src/documents/activation-policy.js";
import type { ActivationInput } from "../../../src/documents/document.types.js";

const base: ActivationInput = {
  requiresReview: false,
  sectionCount: 3,
  textLength: 1000,
  activeTextLength: 1000,
  configuredAcademicYear: "2026-2027",
  detectedAcademicYear: "2026-2027",
};

describe("detectAcademicYear", () => {
  it("detects 2026-2027 from mixed notations", () => {
    expect(detectAcademicYear("curso 26-27 y temporada 2026/2027")).toBe(
      "2026-2027",
    );
    expect(detectAcademicYear("curso 26/27")).toBe("2026-2027");
    expect(detectAcademicYear("curso 2026-2027")).toBe("2026-2027");
  });

  it("ignores non consecutive pairs", () => {
    expect(detectAcademicYear("2026/2028")).toBeNull();
    expect(detectAcademicYear("22-29")).toBeNull();
  });

  it("returns the most frequent, ties go to the greater", () => {
    expect(detectAcademicYear("2025-2026 2026-2027 2026/2027")).toBe(
      "2026-2027",
    );
    expect(detectAcademicYear("2025-2026 2026-2027")).toBe("2026-2027");
    expect(detectAcademicYear("2025-2026 2025/2026 2026-2027")).toBe(
      "2025-2026",
    );
  });

  it("does not match two-digit pairs inside longer numeric sequences", () => {
    expect(detectAcademicYear("curso el 26/27/2026")).toBeNull();
    expect(detectAcademicYear("a 126-27")).toBeNull();
  });

  it("requires a keyword anchor for the two-digit form", () => {
    expect(detectAcademicYear("curso 26-27")).toBe("2026-2027");
    expect(detectAcademicYear("Matrícula 26/27")).toBe("2026-2027");
    expect(detectAcademicYear("MATRICULA 26/27")).toBe("2026-2027");
    expect(detectAcademicYear("horario 13-14 h")).toBeNull();
    expect(detectAcademicYear("alumnos de 12-13 años")).toBeNull();
    expect(detectAcademicYear("del 29-30 de junio")).toBeNull();
    expect(detectAcademicYear("el 11/12 a las 9")).toBeNull();
    expect(detectAcademicYear("9:15-16:30")).toBeNull();
    expect(detectAcademicYear("26-27")).toBeNull();
  });

  it("rejects anchored two-digit matches in disqualifying context", () => {
    expect(detectAcademicYear("Matrícula del 29-30 de junio")).toBeNull();
    expect(detectAcademicYear("curso horario 13-14 h")).toBeNull();
    expect(detectAcademicYear("curso 9:15-16:30")).toBeNull();
    expect(detectAcademicYear("curso de 12-13 años")).toBeNull();
  });

  it("returns null when nothing matches", () => {
    expect(detectAcademicYear("sin curso")).toBeNull();
  });
});

describe("evaluateActivation", () => {
  it("activates when all guards pass", () => {
    expect(evaluateActivation(base)).toEqual({ activate: true, warnings: [] });
  });

  it("blocks on zero sections", () => {
    const d = evaluateActivation({ ...base, sectionCount: 0 });
    expect(d.activate).toBe(false);
    expect(d.warnings.map((w) => w.code)).toContain("NO_SECTIONS");
  });

  it("blocks when text shrinks more than 50%", () => {
    const d = evaluateActivation({ ...base, textLength: 400 });
    expect(d.activate).toBe(false);
    expect(d.warnings.map((w) => w.code)).toContain("TEXT_SHRANK");
    expect(evaluateActivation({ ...base, textLength: 500 }).activate).toBe(
      true,
    );
  });

  it("blocks on academic year mismatch", () => {
    const d = evaluateActivation({
      ...base,
      detectedAcademicYear: "2027-2028",
    });
    expect(d.activate).toBe(false);
    const w = d.warnings.find((x) => x.code === "ACADEMIC_YEAR_MISMATCH");
    expect(w?.message).toContain("2027-2028");
    expect(w?.message).toContain("2026-2027");
    expect(w?.section).toBeNull();
  });

  it("undetected year does not block", () => {
    expect(
      evaluateActivation({ ...base, detectedAcademicYear: null }).activate,
    ).toBe(true);
  });

  it("requiresReview never activates", () => {
    const d = evaluateActivation({ ...base, requiresReview: true });
    expect(d.activate).toBe(false);
    expect(d.warnings.map((w) => w.code)).toEqual(["REVIEW_REQUIRED"]);
  });

  it("first version has no shrink guard", () => {
    const d = evaluateActivation({
      ...base,
      activeTextLength: null,
      textLength: 10,
    });
    expect(d.activate).toBe(true);
  });

  it("returns every applicable warning", () => {
    const d = evaluateActivation({
      ...base,
      requiresReview: true,
      sectionCount: 0,
      textLength: 100,
      detectedAcademicYear: "2027-2028",
    });
    expect(d.warnings.map((w) => w.code).sort()).toEqual([
      "ACADEMIC_YEAR_MISMATCH",
      "NO_SECTIONS",
      "REVIEW_REQUIRED",
      "TEXT_SHRANK",
    ]);
  });
});
