/**
 * Generation layer (capa G) of the evaluation, over the model matrix.
 *
 *   npm run eval:matrix   # every model of EVAL_CHAT_MODELS (2x2 by default)
 *   npm run eval:gate     # only OLLAMA_CHAT_MODEL; exits 1 if any question < 2/3
 *
 * Each question runs 3 times per model with the context pinned to the
 * recorded chunks, so only generation can fail. Every repetition needs
 * dictamen A (required facts, no invented numbers, only injected citations,
 * no URLs) and, for found questions, dictamen B from a reference-free judge
 * (JUDGE_MODEL, phi4:14b by default) at 0.8 or more on both scores.
 *
 * Models run in series and are unloaded (keep_alive 0) when done; the judge
 * runs in its own pass at the end. Writes reports/evaluations/<date>-<HHMMSS>-<sha7>.json
 * and .md (`-gate` for the gate). Needs every model already pulled in Ollama.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { groundingPromptIdentity } from "../src/questions/prompt.js";
import {
  loadQuestions,
  questionsFileHash,
  REPO_ROOT,
  SNAPSHOT_DIR,
} from "./evaluation/corpus.js";
import type {
  EvaluationReport,
  ReportIdentity,
} from "./evaluation/evaluation.types.js";
import {
  EVAL_NOW,
  EVAL_SCORE_THRESHOLD,
  EVAL_TOP_K,
  runAnswer,
} from "./evaluation/harness.js";
import {
  createJudgeChat,
  DEFAULT_JUDGE_MODEL,
  judgeAnswer,
  judgePromptIdentity,
} from "./evaluation/judge.js";
import { gateFailures, runMatrix } from "./evaluation/matrix.js";
import {
  assertJudgeIsNotEvaluated,
  chatModelsFromEnv,
  evalConfig,
  providerFor,
} from "./evaluation/models.js";
import {
  REPORT_SCHEMA,
  renderMarkdown,
  reportBaseName,
} from "./evaluation/report.js";
import { loadSnapshot } from "./evaluation/snapshot.js";

const REPETITIONS = 3;
const PASSES_REQUIRED = 2;
const DEFAULT_THRESHOLD = 0.8;

function threshold(value: string | undefined): number {
  const parsed = value === undefined ? DEFAULT_THRESHOLD : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`Umbral del juez inválido: ${value}`);
  }
  return parsed;
}

function gitSha(): string {
  if (process.env.EVAL_GIT_SHA) return process.env.EVAL_GIT_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
  } catch {
    throw new Error("No se pudo leer el commit: define EVAL_GIT_SHA.");
  }
}

async function installedModels(baseUrl: string): Promise<Set<string>> {
  const response = await fetch(`${baseUrl}/api/tags`);
  if (!response.ok) throw new Error(`Ollama respondió ${response.status}.`);
  const body = (await response.json()) as {
    models?: Array<{ name?: string; model?: string }>;
  };
  return new Set(
    (body.models ?? []).flatMap((model) =>
      [model.name, model.model].filter(
        (name): name is string => typeof name === "string",
      ),
    ),
  );
}

async function main(): Promise<void> {
  const gate = process.argv.includes("--gate");
  const config = evalConfig();
  const baseUrl = config.OLLAMA_BASE_URL.replace(/\/$/, "");
  const productionModel = config.OLLAMA_CHAT_MODEL;
  const models = gate ? [productionModel] : chatModelsFromEnv(process.env);
  const judgeModel = process.env.JUDGE_MODEL ?? DEFAULT_JUDGE_MODEL;
  assertJudgeIsNotEvaluated(judgeModel, models);
  const thresholds = {
    faithfulness: threshold(process.env.JUDGE_FAITHFULNESS_THRESHOLD),
    relevancy: threshold(process.env.JUDGE_RELEVANCY_THRESHOLD),
  };

  const installed = await installedModels(baseUrl);
  const missing = [...models, judgeModel].filter(
    (model) => !installed.has(model),
  );
  if (missing.length > 0) {
    throw new Error(
      `Faltan modelos en Ollama: ${missing.join(", ")}. Descárgalos con ${missing.map((model) => `ollama pull ${model}`).join(" && ")}`,
    );
  }

  const snapshot = loadSnapshot(SNAPSHOT_DIR);
  const questions = loadQuestions().questions;
  const sha = gitSha();
  const prompt = groundingPromptIdentity();
  const judgePrompt = judgePromptIdentity();
  const judgeChat = createJudgeChat({ baseUrl, model: judgeModel });

  const reports = await runMatrix({
    models,
    productionModel,
    questions,
    repetitions: REPETITIONS,
    passesRequired: PASSES_REQUIRED,
    thresholds,
    judgeModel,
    answer: (model, question) =>
      runAnswer({ model: providerFor(model), question, snapshot }),
    judge: (input) => judgeAnswer({ chat: judgeChat }, input),
    unload: async (model) => {
      // The gate shares Ollama with the live API: never evict the model it
      // is serving. The judge and matrix models are always unloaded.
      if (gate && model === productionModel) return;
      await fetch(`${baseUrl}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, keep_alive: 0 }),
      }).catch(() => undefined);
    },
    log: (message) => console.log(message),
  });

  const identity: ReportIdentity = {
    referenceHash: questionsFileHash(),
    snapshotVersion: snapshot.manifest.formatVersion,
    embeddingModel: snapshot.manifest.embeddingModel,
    promptVersion: prompt.version,
    promptHash: prompt.hash,
    judgeModel,
    judgePromptVersion: judgePrompt.version,
    judgePromptHash: judgePrompt.hash,
    repetitions: REPETITIONS,
    passesRequired: PASSES_REQUIRED,
    topK: EVAL_TOP_K,
    scoreThreshold: EVAL_SCORE_THRESHOLD,
    faithfulnessThreshold: thresholds.faithfulness,
    relevancyThreshold: thresholds.relevancy,
    evaluationDate: EVAL_NOW.toISOString(),
  };
  const recordedAt = new Date();
  const report: EvaluationReport = {
    schema: REPORT_SCHEMA,
    recordedAt: recordedAt.toISOString(),
    gitSha: sha,
    identity,
    models: reports,
  };

  const dir =
    process.env.EVAL_REPORTS_DIR ?? join(REPO_ROOT, "reports", "evaluations");
  mkdirSync(dir, { recursive: true });
  const base = join(dir, reportBaseName(recordedAt, sha, gate));
  // "wx": never overwrite an earlier report, even one not committed yet.
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, {
    flag: "wx",
  });
  const markdown = renderMarkdown(report);
  writeFileSync(`${base}.md`, markdown, { flag: "wx" });
  console.log(`\n${markdown}\nInforme: ${base}.json`);

  if (gate) {
    const failures = gateFailures(reports);
    if (failures.length > 0) {
      console.error(
        `\nGate de release: el modelo de producción no alcanza ${PASSES_REQUIRED}/${REPETITIONS} en:\n${failures.map((failure) => `- ${failure}`).join("\n")}`,
      );
      process.exitCode = 1;
    } else {
      console.log(`\nGate de release superado por ${productionModel}.`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
