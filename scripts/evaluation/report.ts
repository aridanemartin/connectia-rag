import type {
  EvaluationQuestion,
  EvaluationReport,
  JudgeThresholds,
  ModelReport,
  ModelSummary,
  QuestionDelta,
  RepetitionResult,
  ReportComparison,
  ReportIdentity,
} from "./evaluation.types.js";

export const REPORT_SCHEMA = "connectia-evaluation-report/v1";

/**
 * A repetition passes when dictamen A passed and, for found questions, the
 * judge gave both scores at or above their thresholds.
 */
export function repetitionPassed(
  result: RepetitionResult,
  expectedStatus: EvaluationQuestion["expectedStatus"],
  thresholds: JudgeThresholds,
): boolean {
  if (!result.checks.passed) return false;
  if (expectedStatus === "not_found") return true;
  return (
    result.judge !== null &&
    result.judge.faithfulness >= thresholds.faithfulness &&
    result.judge.answerRelevancy >= thresholds.relevancy
  );
}

function mean(values: number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((total, value) => total + value, 0) / values.length;
}

/** Aggregates already-judged repetitions into one model's report. */
export function buildModelReport(
  model: string,
  production: boolean,
  questions: Array<{ id: string; repetitions: RepetitionResult[] }>,
  passesRequired: number,
): ModelReport {
  const reports = questions.map(({ id, repetitions }) => {
    const passed = repetitions.filter((result) => result.passed).length;
    return { id, passed, verdict: passed >= passesRequired, repetitions };
  });
  const all = reports.flatMap((question) => question.repetitions);
  const judged = all.flatMap((result) => (result.judge ? [result.judge] : []));
  const summary: ModelSummary = {
    questions: reports.length,
    questionsPassed: reports.filter((question) => question.verdict).length,
    repetitions: all.length,
    repetitionsPassed: all.filter((result) => result.passed).length,
    meanLatencyMs: mean(all.map((result) => result.latencyMs)),
    meanFaithfulness: mean(judged.map((verdict) => verdict.faithfulness)),
    meanRelevancy: mean(judged.map((verdict) => verdict.answerRelevancy)),
    inputTokens: all.reduce(
      (total, result) => total + (result.tokens.input ?? 0),
      0,
    ),
    outputTokens: all.reduce(
      (total, result) => total + (result.tokens.output ?? 0),
      0,
    ),
  };
  return { model, production, questions: reports, summary };
}

/**
 * `<YYYY-MM-DD>-<HHMMSS>-<sha7>` in UTC, with `-gate` for release-gate runs.
 * The time keeps apart several runs of one commit on the same day (e.g. while
 * iterating the prompt), which would otherwise overwrite each other.
 */
export function reportBaseName(
  at: Date,
  gitSha: string,
  gate: boolean,
): string {
  const iso = at.toISOString();
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 19).replaceAll(":", "");
  return `${date}-${time}-${gitSha.slice(0, 7)}${gate ? "-gate" : ""}`;
}

function formatScore(value: number | null): string {
  return value === null ? "—" : value.toFixed(2);
}

function modelHeading(model: ModelReport): string {
  return model.production ? `${model.model} (producción)` : model.model;
}

function repetitionNote(result: RepetitionResult, index: number): string {
  const problems = [
    ...(result.errorCode ? [`error ${result.errorCode}`] : []),
    ...result.checks.failures.map(
      (failure) => `${failure.code}: ${failure.detail}`,
    ),
    ...(result.judgeError ? [`juez: ${result.judgeError}`] : []),
    ...(result.judge && !result.passed && result.checks.passed
      ? [
          `juez fidelidad ${formatScore(result.judge.faithfulness)}, relevancia ${formatScore(result.judge.answerRelevancy)}`,
        ]
      : []),
  ];
  return `  - repetición ${index + 1}: ${problems.join("; ") || "sin detalle"}`;
}

/** Markdown view of a report, generated from the JSON and never edited. */
export function renderMarkdown(report: EvaluationReport): string {
  const { identity, models } = report;
  const ids = [
    ...new Set(models.flatMap((model) => model.questions.map((q) => q.id))),
  ];
  const lines = [
    `# Evaluación de generación · ${report.recordedAt.slice(0, 10)} · ${report.gitSha.slice(0, 7)}`,
    "",
    "Generado por `npm run eval:matrix` desde el JSON del mismo nombre. No editar a mano.",
    "",
    `- Commit: \`${report.gitSha}\``,
    `- Juez: \`${identity.judgeModel}\` (prompt v${identity.judgePromptVersion}, ${identity.judgePromptHash}); umbrales fidelidad ${identity.faithfulnessThreshold}, relevancia ${identity.relevancyThreshold}`,
    `- Prompt de generación: ${identity.promptVersion} (${identity.promptHash}); embeddings \`${identity.embeddingModel}\`; topK ${identity.topK}, umbral ${identity.scoreThreshold}`,
    `- Conjunto de referencia: ${identity.referenceHash.slice(0, 12)}; fecha fijada ${identity.evaluationDate.slice(0, 10)}`,
    `- Una pregunta pasa con ${identity.passesRequired} de ${identity.repetitions} repeticiones.`,
    "",
    `| Pregunta | ${models.map(modelHeading).join(" | ")} |`,
    `| --- | ${models.map(() => "---").join(" | ")} |`,
  ];
  for (const id of ids) {
    const cells = models.map((model) => {
      const question = model.questions.find((entry) => entry.id === id);
      return question
        ? `${question.verdict ? "✔" : "✖"} ${question.passed}/${question.repetitions.length}`
        : "—";
    });
    lines.push(`| ${id} | ${cells.join(" | ")} |`);
  }
  lines.push(
    `| **Preguntas superadas** | ${models.map((model) => `${model.summary.questionsPassed}/${model.summary.questions}`).join(" | ")} |`,
    `| Latencia media (ms) | ${models.map((model) => (model.summary.meanLatencyMs === null ? "—" : Math.round(model.summary.meanLatencyMs).toString())).join(" | ")} |`,
    `| Fidelidad media | ${models.map((model) => formatScore(model.summary.meanFaithfulness)).join(" | ")} |`,
    `| Relevancia media | ${models.map((model) => formatScore(model.summary.meanRelevancy)).join(" | ")} |`,
    `| Tokens (entrada/salida) | ${models.map((model) => `${model.summary.inputTokens}/${model.summary.outputTokens}`).join(" | ")} |`,
  );

  const failures = models.flatMap((model) =>
    model.questions.flatMap((question) => {
      const failed = question.repetitions
        .map((result, index) => ({ result, index }))
        .filter(({ result }) => !result.passed);
      return failed.length === 0
        ? []
        : [
            `- **${model.model} · ${question.id}**`,
            ...failed.map(({ result, index }) => repetitionNote(result, index)),
          ];
    }),
  );
  if (failures.length > 0) {
    lines.push("", "## Repeticiones fallidas", "", ...failures);
  }
  return `${lines.join("\n")}\n`;
}

const IDENTITY_FIELDS: Array<keyof ReportIdentity> = [
  "referenceHash",
  "snapshotVersion",
  "embeddingModel",
  "promptVersion",
  "promptHash",
  "judgeModel",
  "judgePromptVersion",
  "judgePromptHash",
  "repetitions",
  "passesRequired",
  "topK",
  "scoreThreshold",
  "faithfulnessThreshold",
  "relevancyThreshold",
  "evaluationDate",
];

/**
 * Per-model, per-question deltas between two reports, or the identity fields
 * that make them incomparable (another judge, prompt, reference set...).
 */
export function compareReports(
  base: EvaluationReport,
  head: EvaluationReport,
): ReportComparison {
  const reasons = IDENTITY_FIELDS.filter(
    (field) => base.identity[field] !== head.identity[field],
  ).map(
    (field) => `${field}: ${base.identity[field]} → ${head.identity[field]}`,
  );
  if (reasons.length > 0) {
    return {
      comparable: false,
      reasons,
      deltas: [],
      repetitions: head.identity.repetitions,
    };
  }
  const passedIn = (report: EvaluationReport, model: string, id: string) =>
    report.models
      .find((entry) => entry.model === model)
      ?.questions.find((question) => question.id === id)?.passed ?? null;
  const deltas: QuestionDelta[] = [];
  const models = [
    ...new Set([...base.models, ...head.models].map((model) => model.model)),
  ];
  for (const model of models) {
    const ids = [
      ...new Set(
        [...base.models, ...head.models]
          .filter((entry) => entry.model === model)
          .flatMap((entry) => entry.questions.map((question) => question.id)),
      ),
    ];
    for (const id of ids) {
      deltas.push({
        model,
        question: id,
        before: passedIn(base, model, id),
        after: passedIn(head, model, id),
      });
    }
  }
  return {
    comparable: true,
    reasons: [],
    deltas,
    repetitions: head.identity.repetitions,
  };
}

export function formatComparison(comparison: ReportComparison): string {
  if (!comparison.comparable) {
    return [
      "Las ejecuciones no son comparables:",
      ...comparison.reasons.map((reason) => `- ${reason}`),
    ].join("\n");
  }
  const of = (value: number | null) =>
    value === null ? "—" : `${value}/${comparison.repetitions}`;
  return comparison.deltas
    .map((delta) => {
      const change =
        delta.before !== null &&
        delta.after !== null &&
        delta.before !== delta.after
          ? ` (${delta.after - delta.before > 0 ? "+" : ""}${delta.after - delta.before})`
          : "";
      return `${delta.model} · ${delta.question}: ${of(delta.before)} → ${of(delta.after)}${change}`;
    })
    .join("\n");
}
