/** Nigeria is UTC+1 all year, so a day needs no time-zone library. */
export const HOUR = 3_600_000, DAY = 86_400_000;
export const lagosDay = (at: number) => Math.floor((at + HOUR) / DAY);
export const dayStart = (day: number) => day * DAY - HOUR;
export const lagosDate = (at: number) => { const d = new Date(at + HOUR); return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate() }; };
/** The start of day `day` of the month after `at`'s, or this month's if it is still to come. */
export function nextMonthly(at: number, day: number): number {
  const n = lagosDate(at);
  const here = Date.UTC(n.year, n.month, day) - HOUR;
  return here > at ? here : Date.UTC(n.year, n.month + 1, day) - HOUR;
}
export const monthKey = (at: number) => { const n = lagosDate(at); return `${n.year}-${String(n.month + 1).padStart(2, "0")}`; };
export const monthName = (at: number) => new Intl.DateTimeFormat("en-NG", { month: "long", year: "numeric", timeZone: "UTC" }).format(at + HOUR);
