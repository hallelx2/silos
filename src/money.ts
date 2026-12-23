/** Integer kobo inside, decimal strings only at the Bachs boundary. Nothing ever passes through a float. */
export class MoneyError extends Error {}

export function parseNaira(text: string): number {
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new MoneyError(`not a naira amount: ${JSON.stringify(text)}`);
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

export function toNaira(kobo: number): string {
  if (!Number.isSafeInteger(kobo) || kobo < 0) throw new MoneyError(`bad kobo: ${kobo}`);
  return `${Math.floor(kobo / 100)}.${String(kobo % 100).padStart(2, "0")}`;
}

const whole = new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 });
/** 8500000 → "₦85,000"; kobo shown only when there is some. */
export function formatNaira(kobo: number): string {
  const k = Math.abs(kobo) % 100;
  return `${kobo < 0 ? "-" : ""}₦${whole.format(Math.floor(Math.abs(kobo) / 100))}${k ? `.${String(k).padStart(2, "0")}` : ""}`;
}

/** Split exactly, in basis points: largest remainder first, ties by order. The parts always sum to the total. */
export function allocate(total: number, shares: readonly { silo: string; bps: number }[]): { silo: string; amount: number }[] {
  if (shares.reduce((s, x) => s + x.bps, 0) !== 10_000) throw new MoneyError("shares must total 100%");
  const rows = shares.map((s, i) => ({ i, silo: s.silo, amount: Math.floor((total * s.bps) / 10_000), rem: (total * s.bps) % 10_000 }));
  let left = total - rows.reduce((s, r) => s + r.amount, 0);
  for (const r of [...rows].sort((a, b) => b.rem - a.rem || a.i - b.i)) {
    if (left-- <= 0) break;
    r.amount += 1;
  }
  return rows.map(({ silo, amount }) => ({ silo, amount }));
}
