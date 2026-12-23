/**
 * Does the account holder look like the person the sender meant? Order, case, accents and middle names vary, so we
 * compare words: two must match, or all of them when one side has a single word. A doubt goes to the sender.
 */
const TITLES = new Set(["mr", "mrs", "miss", "ms", "dr", "chief", "alhaji", "alhaja", "prof", "engr"]);
const words = (s: string) =>
  new Set(s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length > 1 && !TITLES.has(w)));

export function namesAgree(typed: string, holder: string): boolean {
  const a = words(typed);
  const b = words(holder);
  if (!a.size || !b.size) return false;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared >= Math.min(2, a.size, b.size);
}
