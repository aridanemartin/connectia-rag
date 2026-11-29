const FOUR_DIGIT = /(?<![\d/-])(\d{4})\s?[-/]\s?(\d{4})(?!\d)/g;
// Two-digit form must not touch other digits or `/`- or `-`-separated numbers
// (e.g. `26/27/2026` is a date, not a course).
const TWO_DIGIT = /(?<![\d/-])(\d{2})[-/](\d{2})(?![\d]|[/-]\d)/g;

/**
 * Finds the most frequent academic year (`AAAA-AAAA`) mentioned in the text.
 * Recognises `26-27`, `26/27`, `2026/2027` and `2026-2027`; only consecutive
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
    add(2000 + Number(m[1]), 2000 + Number(m[2]));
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
