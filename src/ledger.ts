import { allocate, parseNaira } from "./money";
import { UserError, type Deps } from "./types";

export interface EntryInput { key: string; from: string; to: string; amount: number; memo: string; sendId?: string }

/** `once` makes a replay of the same entry a no-op; without it, a replay aborts the whole batch. */
export function entry(d: Deps, e: EntryInput, once = false): D1PreparedStatement {
  return d.db.prepare(`INSERT INTO entries (key, from_account, to_account, amount, send_id, memo, at) VALUES (?,?,?,?,?,?,?)${once ? " ON CONFLICT (key) DO NOTHING" : ""}`)
    .bind(e.key, e.from, e.to, e.amount, e.sendId ?? null, e.memo, d.now());
}

export const isShort = (e: unknown) => /CHECK constraint failed/i.test(String((e as Error)?.message)) && /balance/i.test(String((e as Error)?.message));
export const isDuplicate = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as Error)?.message));
export const isIllegalMove = (e: unknown) => /illegal (send|inflow) move/i.test(String((e as Error)?.message));

export async function silos(d: Deps) {
  return (await d.db.prepare("SELECT code, name, balance, sort FROM accounts WHERE kind = 'silo' ORDER BY sort, code").all<{ code: string; name: string; balance: number; sort: number }>()).results;
}

/** What Bachs should be holding for us: every silo plus what is set aside for people. */
export async function expectedAtBachs(d: Deps): Promise<number> {
  const r = await d.db.prepare("SELECT COALESCE(SUM(balance),0) AS n FROM accounts WHERE kind IN ('silo','held')").first<{ n: number }>();
  return r!.n;
}

export async function moveBetweenSilos(d: Deps, m: { key: string; from: string; to: string; amount: number }) {
  if (!Number.isSafeInteger(m.amount) || m.amount <= 0) throw new UserError("BAD_AMOUNT", "Enter an amount above zero.");
  const known = new Set((await silos(d)).map((s) => s.code));
  if (m.from === m.to || !known.has(m.from) || !known.has(m.to)) throw new UserError("BAD_SILO", "Choose two different silos.");
  const key = `move:${m.key}`;
  try {
    await d.db.batch([entry(d, { ...m, key, memo: "Moved between silos" })]);
  } catch (e) {
    if (isShort(e)) throw new UserError("NOT_ENOUGH", "There isn't enough money in that silo.", 409);
    if (!isDuplicate(e)) throw e;
    const old = await d.db.prepare("SELECT from_account, to_account, amount FROM entries WHERE key = ?").bind(key).first<{ from_account: string; to_account: string; amount: number }>();
    if (old?.from_account !== m.from || old.to_account !== m.to || old.amount !== m.amount) throw new UserError("KEY_REUSED", "That request was already used for a different move.", 409);
  }
}

/** A new silo starts empty and outside the split until the owner gives it a share. */
export async function addSilo(d: Deps, typed: string) {
  const name = typed.trim().replace(/\s+/g, " "), list = await silos(d);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (!/^[\p{L}][\p{L}\p{N} &'-]{1,19}$/u.test(name) || !slug) throw new UserError("BAD_NAME", "Use 2 to 20 letters or numbers for the name.");
  if (list.length >= 12) throw new UserError("TOO_MANY", "You can have up to 12 silos.", 409);
  if (list.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new UserError("SILO_EXISTS", "You already have a silo with that name.", 409);
  try {
    await d.db.prepare("INSERT INTO accounts (code, name, kind, sort) VALUES (?, ?, 'silo', ?)").bind(`silo:${slug}`, name, Math.max(...list.map((s) => s.sort)) + 1).run();
  } catch (e) {
    if (isDuplicate(e)) throw new UserError("SILO_EXISTS", "You already have a silo with that name.", 409);
    throw e;
  }
}

export const splitRule = async (d: Deps) =>
  (await d.db.prepare("SELECT silo, bps FROM split_rule ORDER BY silo /* scan-ok: at most one row per silo */").all<{ silo: string; bps: number }>()).results;

export async function setSplit(d: Deps, shares: { silo: string; bps: number }[]) {
  const known = new Set((await silos(d)).map((s) => s.code));
  if (!shares.length || shares.some((s) => !known.has(s.silo) || !Number.isInteger(s.bps) || s.bps < 0) || new Set(shares.map((s) => s.silo)).size !== shares.length ||
    shares.reduce((n, s) => n + s.bps, 0) !== 10_000) throw new UserError("BAD_SPLIT", "The split must add up to exactly 100%.");
  await d.db.batch([d.db.prepare("DELETE FROM split_rule /* scan-ok: at most one row per silo */"), ...shares.map((s) => d.db.prepare("INSERT INTO split_rule (silo, bps) VALUES (?, ?)").bind(s.silo, s.bps))]);
}

/** A customer paid. Record it; it is only split once Bachs says the money is available. */
export async function recordInflow(d: Deps, i: { chargeId: string; gross: number; fee: number; payer: string }) {
  await d.db.prepare("INSERT INTO inflows (charge_id, gross, fee, payer, status, created_at) VALUES (?,?,?,?,'pending',?) ON CONFLICT (charge_id) DO NOTHING")
    .bind(i.chargeId, i.gross, i.fee, i.payer, d.now()).run();
}

/**
 * A deposit over ₦5m can be held for review with no event when it is released, so the balance is the only signal.
 * We split a payment when Bachs holds at least everything we already count on, plus this payment.
 */
export async function splitArrived(d: Deps): Promise<number> {
  const pending = (await d.db.prepare("SELECT charge_id, gross, fee, payer FROM inflows WHERE status = 'pending' ORDER BY created_at LIMIT 50")
    .all<{ charge_id: string; gross: number; fee: number; payer: string }>()).results;
  if (!pending.length) return 0;
  const available = parseNaira(await d.bachs.availableNgn());
  const rule = await splitRule(d);
  let done = 0;
  for (const p of pending) {
    const net = p.gross - p.fee;
    if (available < (await expectedAtBachs(d)) + net) continue; // held or still settling; a smaller one may fit
    const parts = allocate(net, rule).filter((x) => x.amount > 0 && x.silo !== "silo:main");
    try {
      await d.db.batch([
        d.db.prepare("UPDATE inflows SET status = 'split', split_at = ? WHERE charge_id = ?").bind(d.now(), p.charge_id), // the trigger allows this once
        entry(d, { key: `in:${p.charge_id}`, from: "outside:in", to: "silo:main", amount: p.gross, memo: `Payment from ${p.payer}` }),
        ...(p.fee ? [entry(d, { key: `in:${p.charge_id}:fee`, from: "silo:main", to: "outside:fees", amount: p.fee, memo: "Bachs fee" })] : []),
        ...parts.map((x) => entry(d, { key: `in:${p.charge_id}:${x.silo}`, from: "silo:main", to: x.silo, amount: x.amount, memo: `Share of ${p.payer}` })),
      ]);
      done++;
    } catch (e) {
      if (!isIllegalMove(e)) throw e; // another worker split it first
    }
  }
  return done;
}
