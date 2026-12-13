import type {
  AnswerChecks,
  CheckAnswerInput,
  CheckFailure,
  RequiredFact,
} from "./evaluation.types.js";

const URL_PATTERN = /https?:\/\//iu;
/** Chunk ids are UUIDs; models sometimes echo them, and they are not figures. */
const UUID_PATTERN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const NUMBER_PATTERN = /\d+(?:[.,]\d+)?/gu;
/** A `.` or `,` followed by exactly three digits is a thousands separator. */
const THOUSANDS_SEPARATOR = /(\d)[.,](?=\d{3}(?!\d))/gu;

/**
 * Text form shared by every check: lowercase, without diacritics, collapsed
 * whitespace, no thousands separators (1.500 and 1,500 become 1500) and
 * "60 %" written as "60%".
 */
export function normalizeForChecks(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim()
    .replace(THOUSANDS_SEPARATOR, "$1")
    .replace(/(\d) %/gu, "$1%");
}

/**
 * Numbers of an already normalized text, canonicalized so the same quantity
 * written differently compares equal: no leading zeros (08:00 → 8, 0) and a
 * decimal comma read as a dot. A range like 2026-2027 yields both years.
 */
export function extractNumbers(normalized: string): string[] {
  return (normalized.match(NUMBER_PATTERN) ?? []).map((raw) => {
    const [integer = "", decimals] = raw.split(/[.,]/u);
    const whole = integer.replace(/^0+(?=\d)/u, "");
    return decimals === undefined ? whole : `${whole}.${decimals}`;
  });
}

/** The phrasings that satisfy a required fact: one, or every `anyOf` entry. */
export function factAlternatives(fact: RequiredFact): string[] {
  return typeof fact === "string" ? [fact] : fact.anyOf;
}

/**
 * Dictamen A for one repetition: right status, every required fact present,
 * no number missing from the injected context, only injected chunks cited
 * and no URLs. Deterministic; the judge (dictamen B) runs separately.
 */
export function checkAnswer(input: CheckAnswerInput): AnswerChecks {
  const { question, response } = input;
  const failures: CheckFailure[] = [];

  if (response.status !== question.expectedStatus) {
    failures.push({
      code: "STATUS",
      detail: `esperado ${question.expectedStatus}, obtenido ${response.status}`,
    });
    return { passed: false, failures };
  }

  if (question.expectedStatus === "not_found") {
    // Judged on what the user receives: QuestionService drops the
    // explanation and citations a model attaches to a refusal.
    if (response.answer !== null || response.citations.length > 0) {
      failures.push({
        code: "STATUS",
        detail: "not_found debe llegar sin respuesta ni citas",
      });
    }
    return { passed: failures.length === 0, failures };
  }

  const answer = normalizeForChecks(response.answer ?? "");
  for (const fact of question.requiredFacts) {
    const alternatives = factAlternatives(fact);
    if (
      !alternatives.some((alternative) =>
        answer.includes(normalizeForChecks(alternative)),
      )
    ) {
      failures.push({ code: "MISSING_FACT", detail: alternatives.join(" | ") });
    }
  }

  const contextNumbers = new Set(
    input.injected.flatMap((chunk) =>
      extractNumbers(normalizeForChecks(chunk.text)),
    ),
  );
  const invented = new Set(
    extractNumbers(answer.replace(UUID_PATTERN, " ")).filter(
      (number) => !contextNumbers.has(number),
    ),
  );
  for (const number of invented) {
    failures.push({ code: "INVENTED_NUMBER", detail: number });
  }

  for (const chunkId of input.citedChunkIds) {
    if (!input.injectedIds.has(chunkId)) {
      failures.push({ code: "FOREIGN_CITATION", detail: chunkId });
    }
  }

  if (URL_PATTERN.test(response.answer ?? "")) {
    failures.push({
      code: "URL_IN_ANSWER",
      detail: "la respuesta contiene una URL",
    });
  }

  return { passed: failures.length === 0, failures };
}
