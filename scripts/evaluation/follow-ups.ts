import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "../../src/infra/models/models.types.js";
import { standaloneQuestionSchema } from "../../src/questions/answer.schema.js";
import { buildRewritePrompt } from "../../src/questions/prompt.js";
import { factAlternatives, normalizeForChecks } from "./checks.js";
import { REPO_ROOT } from "./corpus.js";
import type {
  FollowUpCase,
  FollowUpCasesFile,
  FollowUpSummary,
  RewriteAttempt,
  RewriteCheck,
} from "./evaluation.types.js";

export const FOLLOW_UPS_FILE = join(
  REPO_ROOT,
  "fixtures",
  "evaluations",
  "follow-ups.json",
);

export function loadFollowUpCases(file = FOLLOW_UPS_FILE): FollowUpCase[] {
  return (JSON.parse(readFileSync(file, "utf8")) as FollowUpCasesFile).cases;
}

/** Which required facts a rewrite lacks and which forbidden ones it says. */
export function checkRewrite(
  item: FollowUpCase,
  rewritten: string,
): RewriteCheck {
  const text = normalizeForChecks(rewritten);
  const missing = item.mustInclude
    .map(factAlternatives)
    .filter((alternatives) =>
      alternatives.every(
        (alternative) => !text.includes(normalizeForChecks(alternative)),
      ),
    )
    .map((alternatives) => alternatives.join(" | "));
  const forbidden = item.mustNotInclude.filter((phrase) =>
    text.includes(normalizeForChecks(phrase)),
  );
  return { missing, forbidden };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Rewrites every case `repetitions` times with the production rewrite
 * prompt. Like QuestionService, a failed or malformed rewrite counts as the
 * original question, which is then checked like any other rewrite.
 */
export async function runFollowUps(
  model: Pick<ModelProvider, "condense">,
  cases: readonly FollowUpCase[],
  repetitions: number,
  stopwatch: () => number = () => performance.now(),
): Promise<RewriteAttempt[]> {
  const attempts: RewriteAttempt[] = [];
  for (const item of cases) {
    for (let repetition = 1; repetition <= repetitions; repetition += 1) {
      const startedAt = stopwatch();
      let rewritten = item.question;
      let failure: string | null = null;
      let outputTokens: number | null = null;
      try {
        const generation = await model.condense({
          system: buildRewritePrompt(),
          question: item.question,
          history: item.history,
        });
        outputTokens = generation.outputTokens;
        const parsed = standaloneQuestionSchema.safeParse(generation.output);
        if (parsed.success) {
          rewritten = parsed.data.question;
        } else {
          failure = "malformed output";
        }
      } catch (error) {
        failure = messageOf(error);
      }
      const check = checkRewrite(item, rewritten);
      attempts.push({
        caseId: item.id,
        repetition,
        rewritten,
        failure,
        check,
        passed: check.missing.length === 0 && check.forbidden.length === 0,
        durationMs: stopwatch() - startedAt,
        outputTokens,
      });
    }
  }
  return attempts;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

export function summarizeFollowUps(
  attempts: readonly RewriteAttempt[],
): FollowUpSummary {
  const byCase = new Map<string, { passed: number; total: number }>();
  for (const attempt of attempts) {
    const entry = byCase.get(attempt.caseId) ?? { passed: 0, total: 0 };
    entry.total += 1;
    entry.passed += attempt.passed ? 1 : 0;
    byCase.set(attempt.caseId, entry);
  }
  const durations = attempts.map((attempt) => attempt.durationMs);
  return {
    passRate:
      attempts.length === 0
        ? 0
        : attempts.filter((attempt) => attempt.passed).length / attempts.length,
    cases: [...byCase].map(([caseId, counts]) => ({ caseId, ...counts })),
    medianDurationMs: durations.length === 0 ? 0 : median(durations),
    maxDurationMs: durations.length === 0 ? 0 : Math.max(...durations),
  };
}
