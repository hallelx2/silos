import { newId } from "./crypto";
import { nextMonthly } from "./days";
import { entry, isDuplicate, isShort, silos } from "./ledger";
import { UserError, type Deps } from "./types";

export interface Rule { id: string; kind: "refill" | "monthly"; from_silo: string; to_silo: string; floor: number | null; target: number | null; amount: number | null; day: number | null; next_at: number | null; active: number; fired: number; last_error: string | null; created_at: number }
const MAX_RULES = 20;

export const listRules = async (d: Deps) => (await d.db.prepare("SELECT * FROM rules ORDER BY id LIMIT 20 /* scan-ok: at most 20 rules */").all<Rule>()).results;

export async function createRule(d: Deps, i: { kind: string; from: string; to: string; floor?: number; target?: number; amount?: number; day?: number }): Promise<Rule> {
  const codes = new Set((await silos(d)).map((s) => s.code)), rules = await listRules(d), now = d.now();
  if (i.from === i.to || !codes.has(i.from) || !codes.has(i.to)) throw new UserError("BAD_SILO", "Choose two different silos.");
  if (rules.length >= MAX_RULES) throw new UserError("TOO_MANY", `You can have up to ${MAX_RULES} rules.`, 409);
  const id = newId("rul", now);
  if (i.kind === "refill") {
    if (!i.floor || !i.target || i.target < i.floor) throw new UserError("BAD_AMOUNT", "The amount to fill to can't be below the amount that starts it.");
    if (rules.some((r) => r.kind === "refill" && r.to_silo === i.to)) throw new UserError("RULE_EXISTS", "That silo already refills itself. Remove that rule first.", 409);
    // A ring of refills would pass the same money round for ever.
    const feeds = new Map(rules.filter((r) => r.kind === "refill").map((r) => [r.to_silo, r.from_silo]));
    for (let at: string | undefined = i.from, n = 0; at && n <= MAX_RULES; at = feeds.get(at), n++) if (at === i.to) throw new UserError("RULE_LOOP", "Those two would keep refilling each other. Choose another silo.", 409);
    await d.db.prepare("INSERT INTO rules (id, kind, from_silo, to_silo, floor, target, created_at) VALUES (?,'refill',?,?,?,?,?)").bind(id, i.from, i.to, i.floor, i.target, now).run();
  } else if (i.kind === "monthly") {
    if (!i.amount) throw new UserError("BAD_AMOUNT", "Enter an amount above zero.");
    if (!Number.isInteger(i.day) || i.day! < 1 || i.day! > 28) throw new UserError("BAD_DAY", "Choose a day from 1 to 28, so it exists in every month.");
    await d.db.prepare("INSERT INTO rules (id, kind, from_silo, to_silo, amount, day, next_at, created_at) VALUES (?,'monthly',?,?,?,?,?,?)").bind(id, i.from, i.to, i.amount, i.day, nextMonthly(now, i.day!), now).run();
  } else throw new UserError("BAD_RULE", "Choose a refill or a monthly move.");
  return (await d.db.prepare("SELECT * FROM rules WHERE id = ?").bind(id).first<Rule>())!;
}

/** A monthly rule switched back on starts from its next date, not from the ones it missed. */
export async function setRule(d: Deps, id: string, active: boolean): Promise<Rule> {
  const r = await d.db.prepare("SELECT * FROM rules WHERE id = ?").bind(id).first<Rule>();
  if (!r) throw new UserError("NOT_FOUND", "We couldn't find that rule.", 404);
  const next = active && !r.active && r.day ? nextMonthly(d.now(), r.day) : r.next_at;
  await d.db.prepare("UPDATE rules SET active = ?, next_at = ?, last_error = NULL WHERE id = ?").bind(active ? 1 : 0, next, id).run();
  return (await d.db.prepare("SELECT * FROM rules WHERE id = ?").bind(id).first<Rule>())!;
}
export const removeRule = async (d: Deps, id: string) => { await d.db.prepare("DELETE FROM rules WHERE id = ?").bind(id).run(); };

/** Free moves inside our own ledger, so nothing leaves the business without a person approving it. */
export async function runRules(d: Deps): Promise<number> {
  let done = 0;
  for (const r of (await listRules(d)).filter((x) => x.active)) {
    const list = await silos(d); // read after the rule, so `fired` is never newer than the balances
    const name = (c: string) => list.find((s) => s.code === c)!.name;
    const has = (c: string) => list.find((s) => s.code === c)!.balance;
    let amount: number, key: string, next = r.next_at;
    if (r.kind === "refill") {
      if (has(r.to_silo) >= r.floor!) { if (r.last_error) await note(d, r, null); continue; }
      amount = r.target! - has(r.to_silo);
      key = `rule:${r.id}:${r.fired}`;
    } else {
      if (r.next_at! > d.now()) continue;
      amount = r.amount!;
      key = `rule:${r.id}:${r.fired}`;
      next = nextMonthly(r.next_at!, r.day!);
    }
    try {
      await d.db.batch([
        entry(d, { key, from: r.from_silo, to: r.to_silo, amount, memo: r.kind === "refill" ? `Refill ${name(r.to_silo)}` : `Monthly move to ${name(r.to_silo)}` }),
        d.db.prepare("UPDATE rules SET fired = fired + 1, next_at = ?, last_error = NULL WHERE id = ? AND fired = ?").bind(next, r.id, r.fired),
      ]);
      done++;
    } catch (e) {
      if (isDuplicate(e)) continue; // another worker did it
      if (!isShort(e)) throw e;
      await note(d, r, `${name(r.from_silo)} doesn't have enough. It will run when it does.`);
    }
  }
  return done;
}
const note = (d: Deps, r: Rule, text: string | null) => d.db.prepare("UPDATE rules SET last_error = ? WHERE id = ? AND fired = ?").bind(text, r.id, r.fired).run();
