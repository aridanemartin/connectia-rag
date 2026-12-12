import type {
  AnswerRun,
  MatrixDependencies,
  ModelReport,
} from "./evaluation.types.js";
import { buildModelReport, repetitionPassed } from "./report.js";

/**
 * Runs the generation layer for every model, strictly in series: all
 * repetitions of one model, then unload it, then the next. Only after every
 * model has answered does the judge run, in its own pass, and it is unloaded
 * at the end, so one model is loaded at a time and generation latency never
 * includes judging. not_found questions are never judged.
 */
export async function runMatrix(
  deps: MatrixDependencies,
): Promise<ModelReport[]> {
  const runs = new Map<string, Map<string, AnswerRun[]>>();
  for (const model of deps.models) {
    const byQuestion = new Map<string, AnswerRun[]>();
    runs.set(model, byQuestion);
    try {
      for (const question of deps.questions) {
        const repetitions: AnswerRun[] = [];
        for (let index = 0; index < deps.repetitions; index += 1) {
          const run = await deps.answer(model, question);
          deps.log(
            `${model} · ${question.id} · ${index + 1}/${deps.repetitions}: ${run.result.status}${run.result.checks.passed ? "" : " ✖"} (${Math.round(run.result.latencyMs)} ms)`,
          );
          repetitions.push(run);
        }
        byQuestion.set(question.id, repetitions);
      }
    } finally {
      await deps.unload(model);
    }
  }

  try {
    for (const model of deps.models) {
      for (const question of deps.questions) {
        if (question.expectedStatus !== "found") continue;
        for (const run of runs.get(model)?.get(question.id) ?? []) {
          if (run.result.answer === null) continue;
          try {
            run.result.judge = await deps.judge({
              question: question.question,
              context: run.injected,
              answer: run.result.answer,
              today: run.today,
            });
          } catch (error) {
            run.result.judgeError =
              error instanceof Error ? error.message : String(error);
          }
          deps.log(
            `juez ${deps.judgeModel} · ${model} · ${question.id}: ${run.result.judge ? `${run.result.judge.faithfulness.toFixed(2)}/${run.result.judge.answerRelevancy.toFixed(2)}` : "error"}`,
          );
        }
      }
    }
  } finally {
    await deps.unload(deps.judgeModel);
  }

  return deps.models.map((model) =>
    buildModelReport(
      model,
      model === deps.productionModel,
      deps.questions.map((question) => {
        const repetitions = (runs.get(model)?.get(question.id) ?? []).map(
          (run) => {
            run.result.passed = repetitionPassed(
              run.result,
              question.expectedStatus,
              deps.thresholds,
            );
            return run.result;
          },
        );
        return { id: question.id, repetitions };
      }),
      deps.passesRequired,
    ),
  );
}

/**
 * Release gate: the questions the production model did not pass. Other
 * models are a comparison and never block a deploy.
 */
export function gateFailures(models: ModelReport[]): string[] {
  const production = models.find((model) => model.production);
  if (!production) return ["No hay modelo de producción en el informe."];
  return production.questions
    .filter((question) => !question.verdict)
    .map(
      (question) =>
        `${production.model} · ${question.id}: ${question.passed}/${question.repetitions.length || 3}`,
    );
}
