import type { Audience } from "../../src/access/access.types.js";

export type {
  EvaluationQuestion,
  EvaluationQuestionsFile,
  LoadedSnapshot,
  SnapshotManifest,
} from "../../scripts/evaluation/evaluation.types.js";

/** What the retrieval layer checks for one reference question. */
export interface RetrievalExpectation {
  id: string;
  audience: Audience;
  expectedSourceKeys: string[];
  expectedSections: string[];
  maxRank?: number;
}

/** Where the first acceptable hit landed for one question. */
export interface RetrievalResult {
  id: string;
  expected: string;
  rank: number | null;
  passed: boolean;
  section: string | null;
  sourceKey: string | null;
  topScore: number | null;
}
