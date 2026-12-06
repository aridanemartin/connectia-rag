import type {
  ActivationDecision,
  ActivationInput,
  VersionWarning,
} from "../sources/sources.types.js";

const SHRINK_RATIO = 0.5;

/**
 * Decides whether a candidate Version is auto-activated. Every guard is
 * evaluated; any warning leaves the Version pending human review.
 */
export function evaluateActivation(input: ActivationInput): ActivationDecision {
  const warnings: VersionWarning[] = [];
  if (input.requiresReview) {
    warnings.push({
      code: "REVIEW_REQUIRED",
      message: "La Fuente requiere revisión manual antes de activarse.",
      section: null,
    });
  }
  if (input.sectionCount === 0) {
    warnings.push({
      code: "NO_SECTIONS",
      message: "La Fuente no tiene ninguna sección con contenido.",
      section: null,
    });
  }
  if (
    input.activeTextLength !== null &&
    input.textLength < input.activeTextLength * SHRINK_RATIO
  ) {
    warnings.push({
      code: "TEXT_SHRANK",
      message: `El texto se ha reducido de ${input.activeTextLength} a ${input.textLength} caracteres (más de un ${Math.round((1 - SHRINK_RATIO) * 100)} %).`,
      section: null,
    });
  }
  if (
    input.detectedAcademicYear !== null &&
    input.detectedAcademicYear !== input.configuredAcademicYear
  ) {
    warnings.push({
      code: "ACADEMIC_YEAR_MISMATCH",
      message: `La Fuente parece referirse a ${input.detectedAcademicYear}, pero está configurada como ${input.configuredAcademicYear}.`,
      section: null,
    });
  }
  return { activate: warnings.length === 0, warnings };
}
