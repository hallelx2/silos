import { lagosDate, monthKey, monthName } from "./days";
import { silos } from "./ledger";
import { createSend, ensurePerson, MIN_SEND, PAYOUT_FEE } from "./sends";
import { UserError, type Deps } from "./types";

const MAX = 50;
interface Row { person_id: string; amount: number; name: string; email: string; username: string | null; ready: number }

/** This month's payday. The month is part of each payment's key, so nobody can be paid twice for one month. */
export async function payday(d: Deps) {
  const now = d.now(), month = monthKey(now);
  const set = (await d.db.prepare("SELECT day, silo FROM payroll_settings WHERE one = 1").first<{ day: number; silo: string }>())!;
  const rows = (await d.db.prepare(`SELECT r.person_id, r.amount, p.name, p.email, p.username, p.destination_id IS NOT NULL AS ready
    FROM payroll r JOIN people p ON p.id = r.person_id ORDER BY r.person_id LIMIT ${MAX} /* scan-ok: at most 50 people */`).all<Row>()).results;
  const people = [];
  for (const r of rows) {
    const s = await d.db.prepare("SELECT id, status, amount FROM sends WHERE client_key = ?").bind(key(month, r.person_id)).first<{ id: string; status: string; amount: number }>();
    people.push({ person_id: r.person_id, name: r.name, email: r.email, username: r.username, ready: !!r.ready, amount: s?.amount ?? r.amount, send_id: s?.id ?? null, status: s?.status ?? null });
  }
  const due = people.filter((p) => !p.send_id);
  const total = due.reduce((n, p) => n + p.amount + PAYOUT_FEE, 0);
  const balance = (await silos(d)).find((s) => s.code === set.silo)!.balance;
  return { month, name: monthName(now), day: set.day, silo: set.silo, due: lagosDate(now).day >= set.day && due.length > 0, people, left: due.length, fee: due.length * PAYOUT_FEE, total, short: Math.max(0, total - balance) };
}
const key = (month: string, person: string) => `payday:${month}:${person}`;

export async function setPayday(d: Deps, i: { day: number; silo: string }) {
  if (!Number.isInteger(i.day) || i.day < 1 || i.day > 28) throw new UserError("BAD_DAY", "Choose a day from 1 to 28, so it exists in every month.");
  if (!(await silos(d)).some((s) => s.code === i.silo)) throw new UserError("BAD_SILO", "Choose a silo to pay from.");
  await d.db.prepare("UPDATE payroll_settings SET day = ?, silo = ? WHERE one = 1").bind(i.day, i.silo).run();
}
export async function putOnPayroll(d: Deps, i: { to: string; name?: string; amount: number }) {
  if (!Number.isSafeInteger(i.amount) || i.amount < MIN_SEND) throw new UserError("BAD_AMOUNT", "The smallest amount you can send is ₦100.");
  const p = await ensurePerson(d, i.to, i.name);
  const n = await d.db.prepare(`SELECT COUNT(*) AS n FROM payroll /* scan-ok: at most ${MAX} rows */`).first<{ n: number }>();
  if (n!.n >= MAX && !(await d.db.prepare("SELECT 1 FROM payroll WHERE person_id = ?").bind(p.id).first())) throw new UserError("TOO_MANY", `Payday can hold up to ${MAX} people.`, 409);
  await d.db.prepare("INSERT INTO payroll (person_id, amount) VALUES (?,?) ON CONFLICT (person_id) DO UPDATE SET amount = excluded.amount").bind(p.id, i.amount).run();
}
export const takeOffPayroll = async (d: Deps, personId: string) => { await d.db.prepare("DELETE FROM payroll WHERE person_id = ?").bind(personId).run(); };

/** The owner approves an exact month and total. If either has changed since they looked, nothing is paid. */
export async function runPayday(d: Deps, approved: { month: string; total: number }) {
  const p = await payday(d);
  if (approved.month !== p.month || approved.total !== p.total) throw new UserError("CHANGED", "Payday changed since you opened it. Check it again.", 409);
  if (!p.left) throw new UserError("NOTHING_DUE", "Everyone has been paid this month.", 409);
  if (p.short) throw new UserError("NOT_ENOUGH", "There isn't enough money in that silo.", 409);
  const problems: { name: string; message: string }[] = [];
  for (const r of p.people.filter((x) => !x.send_id)) {
    try {
      await createSend(d, { key: key(p.month, r.person_id), to: r.email, name: r.name, silo: p.silo, amount: r.amount, note: `${p.name} salary` });
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      problems.push({ name: r.name, message: e.message });
    }
  }
  return { ...(await payday(d)), problems };
}
