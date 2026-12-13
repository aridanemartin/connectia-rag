/**
 * Evaluates the follow-up rewrite: each case of
 * fixtures/evaluations/follow-ups.json is rewritten with the production
 * prompt and model settings (REWRITE_MAX_TOKENS, REWRITE_TIMEOUT_MS) and
 * checked for the facts its standalone question must and must not carry.
 *
 *   npm run eval:follow-ups                       # 3 repetitions, readable report
 *   npm run eval:follow-ups -- --repetitions 5
 *   npm run eval:follow-ups -- --json             # every attempt as JSON
 *   npm run eval:follow-ups -- --gate             # exits 1 below EVAL_FOLLOW_UP_MIN_PASS (0.9)
 *
 * The chat model is OLLAMA_CHAT_MODEL (qwen3:8b by default) at
 * OLLAMA_BASE_URL (http://127.0.0.1:11434 by default).
 */

import { OllamaProvider } from "../src/infra/models/ollama-provider.js";
import {
  loadFollowUpCases,
  runFollowUps,
  summarizeFollowUps,
} from "./evaluation/follow-ups.js";
import { evalConfig } from "./evaluation/models.js";

function numberArgument(
  args: string[],
  name: string,
  fallback: number,
): number {
  const index = args.indexOf(name);
  const value = index === -1 ? undefined : Number(args[index + 1]);
  return value !== undefined && Number.isInteger(value) && value > 0
    ? value
    : fallback;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const repetitions = numberArgument(args, "--repetitions", 3);
  const minPass = Number(process.env.EVAL_FOLLOW_UP_MIN_PASS ?? "0.9");
  // The rewrite keeps its production deadline even though evalConfig
  // stretches the generation one for slow laptops.
  const config = evalConfig({
    REWRITE_TIMEOUT_MS: process.env.REWRITE_TIMEOUT_MS ?? "60000",
  });
  const provider = new OllamaProvider(config);

  const attempts = await runFollowUps(
    provider,
    loadFollowUpCases(),
    repetitions,
  );
  const summary = summarizeFollowUps(attempts);

  if (args.includes("--json")) {
    console.log(
      JSON.stringify(
        { model: config.OLLAMA_CHAT_MODEL, summary, attempts },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `Follow-up rewrites · ${config.OLLAMA_CHAT_MODEL} · ${repetitions} repetitions\n`,
    );
    for (const attempt of attempts) {
      const mark = attempt.passed ? "✔" : "✖";
      const why = [
        ...attempt.check.missing.map((fact) => `falta: ${fact}`),
        ...attempt.check.forbidden.map((phrase) => `sobra: ${phrase}`),
        ...(attempt.failure ? [`fallo: ${attempt.failure}`] : []),
      ].join("; ");
      console.log(
        `${mark} ${attempt.caseId} #${attempt.repetition} ${Math.round(attempt.durationMs)} ms ` +
          `${attempt.outputTokens ?? "?"} tok → ${attempt.rewritten}${why ? `  (${why})` : ""}`,
      );
    }
    console.log("");
    for (const item of summary.cases) {
      console.log(`${item.caseId}: ${item.passed}/${item.total}`);
    }
    console.log(
      `\nAciertos: ${(summary.passRate * 100).toFixed(0)} % · ` +
        `mediana ${Math.round(summary.medianDurationMs)} ms · máximo ${Math.round(summary.maxDurationMs)} ms`,
    );
  }

  if (args.includes("--gate") && summary.passRate < minPass) {
    console.error(
      `Por debajo del umbral: ${(summary.passRate * 100).toFixed(0)} % < ${(minPass * 100).toFixed(0)} %`,
    );
    process.exitCode = 1;
  }
}

await main();
