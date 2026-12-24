import { DAY, HOUR, dayStart, lagosDay } from "./days";
import type { Deps } from "./types";

const LEFT = "('sending','paid','waiting','claimed','review')"; // money that has gone, or is promised

export async function payees(d: Deps) {
  const rows = (await d.db.prepare(`SELECT p.name, p.email, p.username, p.holder_name, p.account_last4, p.destination_id IS NOT NULL AS ready,
      (SELECT COALESCE(SUM(amount),0) FROM sends s WHERE s.person_id = p.id AND s.status = 'paid') AS paid
    FROM people p ORDER BY p.name, p.id LIMIT 500 /* scan-ok: only the people this business has paid */`)
    .all<{ name: string; email: string; username: string | null; holder_name: string | null; account_last4: string | null; ready: number; paid: number }>()).results;
  return rows.map((r) => ({ ...r, ready: !!r.ready }));
}

/** Payments the sender can still take back. */
export const openSends = async (d: Deps) =>
  (await d.db.prepare(`SELECT s.id, s.typed_name AS name, p.email, p.username, s.amount, s.status FROM sends s JOIN people p ON p.id = s.person_id
    WHERE s.status IN ('waiting','claimed','review','failed') ORDER BY s.created_at DESC LIMIT 20`)
    .all<{ id: string; name: string; email: string; username: string | null; amount: number; status: string }>()).results;

/** The newest payment that was split and exactly where each kobo went, so the app can show it happening. */
export async function lastSplit(d: Deps) {
  const i = await d.db.prepare("SELECT charge_id, gross, fee, payer, split_at FROM inflows WHERE split_at IS NOT NULL ORDER BY split_at DESC, charge_id DESC LIMIT 1")
    .first<{ charge_id: string; gross: number; fee: number; payer: string; split_at: number }>();
  if (!i) return null;
  const parts = (await d.db.prepare("SELECT to_account AS silo, amount FROM entries WHERE key > ? AND key < ? AND to_account <> 'outside:fees'")
    .bind(`in:${i.charge_id}:`, `in:${i.charge_id};`).all<{ silo: string; amount: number }>()).results;
  const main = i.gross - i.fee - parts.reduce((n, p) => n + p.amount, 0);
  return { id: i.charge_id, payer: i.payer, gross: i.gross, fee: i.fee, at: i.split_at, parts: main ? [{ silo: "silo:main", amount: main }, ...parts] : parts };
}

export async function week(d: Deps) {
  const today = lagosDay(d.now()), first = today - 6;
  const days = Array.from({ length: 7 }, (_, i) => ({ day: first + i, in: {} as Record<string, number>, out: {} as Record<string, number> }));
  const add = (day: number, side: "in" | "out", silo: string, n: number) => { const x = days[day - first]; if (x) x[side][silo] = (x[side][silo] ?? 0) + n; };
  const out = (await d.db.prepare(`SELECT (created_at + ${HOUR}) / ${DAY} AS day, silo, SUM(amount + fee) AS n FROM sends WHERE created_at >= ? AND status IN ${LEFT} GROUP BY day, silo`)
    .bind(dayStart(first)).all<{ day: number; silo: string; n: number }>()).results;
  for (const r of out) add(r.day, "out", r.silo, r.n);
  const came = (await d.db.prepare(`SELECT (at + ${HOUR}) / ${DAY} AS day, from_account AS a, to_account AS b, SUM(amount) AS n FROM entries INDEXED BY entries_at WHERE at >= ? AND substr(key, 1, 3) = 'in:' GROUP BY day, a, b`)
    .bind(dayStart(first)).all<{ day: number; a: string; b: string; n: number }>()).results;
  for (const r of came) {
    if (r.a.startsWith("silo:")) add(r.day, "in", r.a, -r.n);
    if (r.b.startsWith("silo:")) add(r.day, "in", r.b, r.n);
  }
  return { today, days };
}

export async function dayItems(d: Deps, day: number) {
  const [a, b] = [dayStart(day), dayStart(day + 1)];
  const out = (await d.db.prepare("SELECT id, typed_name AS name, note, silo, amount + fee AS amount, status, created_at AS at FROM sends WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT 50")
    .bind(a, b).all()).results;
  const came = (await d.db.prepare("SELECT charge_id AS id, payer AS name, gross - fee AS amount, split_at AS at FROM inflows WHERE split_at >= ? AND split_at < ? ORDER BY split_at DESC LIMIT 50")
    .bind(a, b).all()).results;
  return { out, in: came };
}

/** One silo's history, newest first. `before` is the last entry id already shown. */
export async function siloEntries(d: Deps, silo: string, before = Number.MAX_SAFE_INTEGER) {
  const one = (col: string) => `SELECT * FROM (SELECT id, from_account, to_account, amount, memo, at, send_id FROM entries WHERE ${col} = ?1 AND id < ?2 ORDER BY id DESC LIMIT 30)`;
  const rows = (await d.db.prepare(`${one("from_account")} UNION ALL ${one("to_account")} ORDER BY id DESC LIMIT 30 /* scan-ok: at most 60 rows, read by index */`).bind(silo, before)
    .all<{ id: number; from_account: string; to_account: string; amount: number; memo: string; at: number; send_id: string | null }>()).results;
  return { entries: rows.map((r) => ({ id: r.id, amount: r.to_account === silo ? r.amount : -r.amount, other: r.to_account === silo ? r.from_account : r.to_account, memo: r.memo, at: r.at, send_id: r.send_id })), before: rows.length === 30 ? rows.at(-1)!.id : null };
}
