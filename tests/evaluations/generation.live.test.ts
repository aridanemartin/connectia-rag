/**
 * Live smoke test of the generation layer (capa G): one question against the
 * production chat model through the pinned-context harness, dictamen A only.
 * It writes no report; the full matrix is `npm run eval:matrix`.
 *
 * Skipped unless EVAL_LIVE=true (needs Ollama with OLLAMA_CHAT_MODEL,
 * default gemma3:12b). `npm run eval:live` runs it.
 *
 * @vitest-environment node
 */

import { describe, expect, it } from "vitest";
import {
  loadQuestions,
  SNAPSHOT_DIR,
} from "../../scripts/evaluation/corpus.js";
import { runAnswer } from "../../scripts/evaluation/harness.js";
import { providerFor } from "../../scripts/evaluation/models.js";
import { loadSnapshot } from "../../scripts/evaluation/snapshot.js";

const LIVE = process.env.EVAL_LIVE === "true";
const MODEL = process.env.OLLAMA_CHAT_MODEL ?? "gemma3:12b";

describe.skipIf(!LIVE)(`capa G en vivo · ${MODEL}`, () => {
  it("answers ia-big-data-duracion with its required facts", async () => {
    const question = loadQuestions().questions.find(
      (entry) => entry.id === "ia-big-data-duracion",
    );
    if (!question) throw new Error("Falta la pregunta ia-big-data-duracion.");

    const run = await runAnswer({
      model: providerFor(MODEL),
      question,
      snapshot: loadSnapshot(SNAPSHOT_DIR),
    });

    expect(run.result.checks.passed, JSON.stringify(run.result, null, 2)).toBe(
      true,
    );
  }, 300_000);
});
