/**
 * Compares two generation reports written by eval:matrix.
 *
 *   npm run eval:compare -- reports/evaluations/<base>.json reports/evaluations/<head>.json
 *
 * Prints the change in repetitions passed per model and question. Refuses,
 * with exit code 2, when the runs differ in anything that changes what a pass
 * means (judge, prompts, reference set, embedding model, thresholds...).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { EvaluationReport } from "./evaluation/evaluation.types.js";
import {
  compareReports,
  formatComparison,
  REPORT_SCHEMA,
} from "./evaluation/report.js";

function load(path: string): EvaluationReport {
  const report = JSON.parse(readFileSync(path, "utf8")) as EvaluationReport;
  if (report.schema !== REPORT_SCHEMA) {
    throw new Error(
      `${path}: esquema ${report.schema}, se esperaba ${REPORT_SCHEMA}.`,
    );
  }
  return report;
}

function main(): void {
  const [basePath, headPath] = process.argv.slice(2);
  if (!basePath || !headPath) {
    console.error("Uso: npm run eval:compare -- <base.json> <head.json>");
    process.exit(1);
  }
  const comparison = compareReports(load(basePath), load(headPath));
  console.log(formatComparison(comparison));
  if (!comparison.comparable) process.exitCode = 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
