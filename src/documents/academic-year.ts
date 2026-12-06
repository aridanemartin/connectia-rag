const FOUR_DIGIT = /(?<![\d/-])(\d{4})\s?[-/]\s?(\d{4})(?!\d)/g;
// Two-digit form must not touch other digits or `/`- or `-`-separated numbers
// (e.g. `26/27/2026` is a date, not a course).
const TWO_DIGIT = /(?<![\d/-])(\d{2})[-/](\d{2})(?![\d]|[/-]\d)/g;

const ANCHOR_WINDOW = 30;
const ANCHOR_KEYWORDS =
  /curso|temporada|academico|academica|matricula|convalidaciones/;
const NOT_A_COURSE_AFTER =
  /^\s*(h\b|horas?\b|años?\b|de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b)/i;

function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

/**
 * Two-digit pairs are ambiguous (hours, ages, dates), so they only count when
 * a course keyword precedes them and no time/age/date context surrounds them.
 */
function isCourseTwoDigit(
  text: string,
  index: number,
  length: number,
): boolean {
  const before = text.slice(Math.max(0, index - ANCHOR_WINDOW), index);
  if (!ANCHOR_KEYWORDS.test(stripAccents(before).toLowerCase())) {
    return false;
  }
  const after = text.slice(index + length);
  return !(
    text[index - 1] === ":" ||
    after.startsWith(":") ||
    NOT_A_COURSE_AFTER.test(after)
  );
}

/**
 * Finds the most frequent academic year (`AAAA-AAAA`) mentioned in the text.
 * Recognises anchored `26-27`, `26/27`, `2026/2027` and `2026-2027`; only consecutive
 * pairs count. Ties resolve to the later year. Returns null when none found.
 */
export function detectAcademicYear(text: string): string | null {
  const counts = new Map<number, number>();
  const add = (start: number, end: number) => {
    if (end === start + 1) {
      counts.set(start, (counts.get(start) ?? 0) + 1);
    }
  };
  for (const m of text.matchAll(FOUR_DIGIT)) {
    add(Number(m[1]), Number(m[2]));
  }
  for (const m of text.matchAll(TWO_DIGIT)) {
    if (isCourseTwoDigit(text, m.index, m[0].length)) {
      add(2000 + Number(m[1]), 2000 + Number(m[2]));
    }
  }
  let best: number | null = null;
  for (const [start, count] of counts) {
    if (
      best === null ||
      count > (counts.get(best) ?? 0) ||
      (count === counts.get(best) && start > best)
    ) {
      best = start;
    }
  }
  return best === null ? null : `${best}-${best + 1}`;
}
