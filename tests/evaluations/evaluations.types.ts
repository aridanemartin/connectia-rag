import type { Audience } from "../../src/sources/sources.types.js";

export interface EvaluationQuestion {
  id: string;
  question: string;
  audience: Audience;
  expectedStatus: "found" | "not_found";
  expectedSourceKeys: string[];
  expectedSections: string[];
}

export interface EvaluationQuestionsFile {
  schema: string;
  academicYear: string;
  questions: EvaluationQuestion[];
}
