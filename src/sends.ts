/**
 * Sending money to an email address.
 *
 * Create sets amount + fee aside inside our own balance. Nothing leaves Bachs until the person has proved the email,
 * added an account, and its holder's name agrees with the sender. Then: transfer (free) to the person's Bachs
 * balance, then payout (₦50) to their account. Before repeating either call we look for the first one, so a lost
 * response cannot pay twice.
 */
import { BachsRefused, BachsUnknown, type Payout } from "./bachs";
import { claimCode, claimToken, newId, sameText } from "./crypto";
import { entry, isDuplicate, isIllegalMove, isShort, silos } from "./ledger";
import { queue } from "./mail";
import type { SendStatus } from "./machine";
import { toNaira } from "./money";
import { namesAgree } from "./names";
import { UserError, type Deps, type Person, type Send } from "./types";
import { findUsername } from "./usernames";

export const PAYOUT_FEE = 5_000; // ₦50
export const MIN_SEND = 10_000; //  ₦100, the smallest naira payout
export const CLAIM_DAYS = 7;
const MIN = 60_000;
const DAY = 86_400_000;
const CODE = { minutes: 10, tries: 5, perHour: 5, perSend: 15 };

export const getSend = (d: Deps, id: string) => d.db.prepare("SELECT * FROM sends WHERE id = ?").bind(id).first<Send>();
export const getPerson = (d: Deps, id: string) => d.db.prepare("SELECT * FROM people WHERE id = ?").bind(id).first<Person>();
const mustSend = async (d: Deps, id: string) => (await getSend(d, id)) ?? Promise.reject(new UserError("NOT_FOUND", "We couldn't find that payment.", 404));

/** The table's trigger aborts the whole batch if this move isn't allowed from where the send is now. */
function move(d: Deps, id: string, to: SendStatus, more: Record<string, string | number | null> = {}): D1PreparedStatement {
  const cols = Object.keys(more);
  return d.db.prepare(`UPDATE sends SET status = ?, updated_at = ?, tries = 0${cols.map((c) => `, ${c} = ?`).join("")} WHERE id = ?`).bind(to, d.now(), ...cols.map((c) => more[c]!), id);
}

const TOO_LATE = "This payment has already moved on. Refresh to see where it is.";
async function commit(d: Deps, statements: D1PreparedStatement[], onLate: "throw" | "ignore" = "throw"): Promise<boolean> {
  try {
    await d.db.batch(statements);
    return true;
  } catch (e) {
    if (!isIllegalMove(e)) throw e;
    if (onLate === "ignore") return false;
    throw new UserError("TOO_LATE", TOO_LATE, 409);
  }
}

// ── The sender ───────────────────────────────────────────────────────────────

/** `to` is an email address with the person's name, or a @username on its own. */
async function readPerson(d: Deps, to: string, typed?: string) {
  const known = to.trim().startsWith("@") ? await findUsername(d, to) : null;
  const email = known?.email ?? to.trim().toLowerCase();
  const name = (known?.name ?? typed ?? "").trim().replace(/\s+/g, " ");
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) || email.length > 254) throw new UserError("BAD_EMAIL", "Check the email address.");
  if (!name || name.length > 80) throw new UserError("BAD_NAME", "Enter the person's name.");
  if (email === d.cfg.ownerEmail.toLowerCase() || d.cfg.ownDomains.some((x) => email.endsWith(`@${x.toLowerCase()}`))) {
    throw new UserError("OWN_EMAIL", "Use the person's personal email. Bachs doesn't accept addresses on your own domain.");
  }
  return { email, name };
}
async function savePerson(d: Deps, email: string, name: string): Promise<Person> {
  await d.db.prepare("INSERT INTO people (id, email, name, created_at) VALUES (?,?,?,?) ON CONFLICT (email) DO NOTHING").bind(newId("per", d.now()), email, name, d.now()).run();
  return (await d.db.prepare("SELECT * FROM people WHERE email = ?").bind(email).first<Person>())!;
}
export const ensurePerson = async (d: Deps, to: string, typed?: string) => { const p = await readPerson(d, to, typed); return savePerson(d, p.email, p.name); };

export interface NewSend { key: string; to: string; name?: string; silo: string; amount: number; note?: string }

export async function createSend(d: Deps, i: NewSend): Promise<Send> {
  const { email, name } = await readPerson(d, i.to, i.name);
  const note = (i.note ?? "").trim();
  // Bachs allows payments for real work or goods, not person-to-person transfers (bachs.io/aup section 5, read 2026-12-23).
  if (!note) throw new UserError("NO_REASON", "Say what this payment is for.");
  if (note.length > 140) throw new UserError("BAD_NOTE", "Keep the note under 140 characters.");
  if (!i.key || i.key.length > 100) throw new UserError("BAD_KEY", "Missing request key.");
  if (!Number.isSafeInteger(i.amount) || i.amount < MIN_SEND) throw new UserError("BAD_AMOUNT", "The smallest amount you can send is ₦100.");
  if (!(await silos(d)).some((s) => s.code === i.silo)) throw new UserError("BAD_SILO", "Choose a silo to send from.");

  const now = d.now();
  const person = await savePerson(d, email, name);

  // Someone who has claimed before is paid straight away, unless the name now looks wrong.
  const status: SendStatus = !person.destination_id ? "waiting" : holderOk(person, name) ? "sending" : "review";
  const id = newId("snd", now);
  try {
    await d.db.batch([
      d.db.prepare(`INSERT INTO sends (id, client_key, person_id, silo, amount, fee, typed_name, note, status, dest_id, dest_holder, dest_last4, next_at, expires_at, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, i.key, person.id, i.silo, i.amount, PAYOUT_FEE, name, note, status, ...(status === "sending" ? [person.destination_id, person.holder_name, person.account_last4] : [null, null, null]), now, now + CLAIM_DAYS * DAY, now, now),
      entry(d, { key: `${id}:hold`, from: i.silo, to: "held", amount: i.amount + PAYOUT_FEE, sendId: id, memo: `Set aside for ${name}` }),
      ...(status === "waiting" ? [queue(d, "claim", id)] : []),
    ]);
  } catch (e) {
    if (isShort(e)) throw new UserError("NOT_ENOUGH", "There isn't enough money in that silo.", 409);
    if (!isDuplicate(e)) throw e;
    const old = await d.db.prepare("SELECT * FROM sends WHERE client_key = ?").bind(i.key).first<Send>();
    if (!old) throw e;
    if (old.person_id !== person.id || old.amount !== i.amount || old.silo !== i.silo) throw new UserError("KEY_REUSED", "That request was already used for a different payment.", 409);
    return old;
  }
  if (status === "sending") await advance(d, id);
  return (await getSend(d, id))!;
}

/** Pin the account that was just checked. */
const to = (p: Person) => ({ dest_id: p.destination_id, dest_holder: p.holder_name, dest_last4: p.account_last4 });
const holderOk = (p: Person, typed: string) => !!p.holder_name && (p.holder_name === p.confirmed_holder || namesAgree(typed, p.holder_name));

const release = (d: Deps, s: Send, why: string) =>
  entry(d, { key: `${s.id}:release`, from: "held", to: s.silo, amount: s.amount + s.fee, sendId: s.id, memo: why });

/** Before the transfer, this simply releases the money. After a failed payout, it pulls the money back first. */
export async function cancelSend(d: Deps, id: string): Promise<Send> {
  const s = await mustSend(d, id);
  if (s.status === "cancelled" || s.status === "returned" || s.status === "returning") return s;
  if (s.status === "failed" || (s.status === "review" && s.transfer_id)) {
    await commit(d, [move(d, id, "returning", { next_at: d.now() })]);
    await advance(d, id);
  } else {
    await commit(d, [move(d, id, "cancelled"), release(d, s, "Cancelled"), ...(s.attempt === 1 && (await wasEmailed(d, id)) ? [queue(d, "cancelled", id)] : [])]);
  }
  return mustSend(d, id);
}
const wasEmailed = async (d: Deps, id: string) => !!(await d.db.prepare("SELECT 1 AS x FROM outbox WHERE dedupe_key = ?").bind(`claim:${id}`).first());

/** The sender has seen the real account holder's name and says yes, that's them. They confirm the name they saw. */
export async function confirmHolder(d: Deps, id: string, holder: string): Promise<Send> {
  const s = await mustSend(d, id);
  const p = (await getPerson(d, s.person_id))!;
  if (!p.destination_id || (p.holder_name ?? "") !== holder) throw new UserError("HOLDER_CHANGED", "The account has changed. Check the name again.", 409);
  await commit(d, [
    move(d, id, "sending", { next_at: d.now(), last_error: null, ...to(p) }),
    d.db.prepare("UPDATE people SET confirmed_holder = ? WHERE id = ? AND holder_name = ?").bind(holder, p.id, holder),
  ]);
  await advance(d, id);
  return mustSend(d, id);
}

export async function retrySend(d: Deps, id: string): Promise<Send> {
  const s = await mustSend(d, id);
  if (s.status !== "failed") throw new UserError("TOO_LATE", TOO_LATE, 409);
  const p = (await getPerson(d, s.person_id))!;
  // They may have changed accounts since. An unchecked name goes back to the sender, not to the bank.
  await commit(d, [nextAttempt(d, s, holderOk(p, s.typed_name) ? "sending" : "review", p)]);
  await advance(d, id);
  return mustSend(d, id);
}
const nextAttempt = (d: Deps, s: Send, status: "sending" | "review", p: Person) =>
  move(d, s.id, status, { ...to(p), attempt: s.attempt + 1, payout_id: null, payout_started_at: null, next_at: d.now(), last_error: null, expires_at: d.now() + CLAIM_DAYS * DAY });

// ── The person being paid ────────────────────────────────────────────────────

export async function openClaim(d: Deps, id: string, token: string): Promise<Send> {
  if (!sameText(token, await claimToken(d.cfg.secret, id))) throw new UserError("NOT_FOUND", "This link isn't valid.", 404);
  return mustSend(d, id);
}

export async function requestCode(d: Deps, s: Send) {
  if (["cancelled", "expired", "returned", "returning"].includes(s.status)) throw new UserError("CLOSED", "This payment is no longer available.", 409);
  const now = d.now();
  const id = newId("cod", now);
  const [made] = await d.db.batch([
    d.db.prepare(`INSERT INTO claim_codes (id, send_id, created_at, expires_at) SELECT ?1, ?2, ?3, ?4
      WHERE (SELECT COUNT(*) FROM claim_codes WHERE send_id = ?2 AND created_at > ?5) < ?6 AND (SELECT COUNT(*) FROM claim_codes WHERE send_id = ?2) < ?7`)
      .bind(id, s.id, now, now + CODE.minutes * MIN, now - 60 * MIN, CODE.perHour, CODE.perSend),
    d.db.prepare(`INSERT INTO outbox (id, dedupe_key, kind, send_id, ref, next_at, created_at) SELECT ?1, ?2, 'code', ?3, ?4, ?5, ?5 WHERE EXISTS (SELECT 1 FROM claim_codes WHERE id = ?4)`)
      .bind(newId("eml", now), `code:${id}`, s.id, id, now),
  ]);
  if (!made!.meta.changes) throw new UserError("TOO_MANY", "Too many codes requested. Try again in an hour.", 429);
}

export async function verifyCode(d: Deps, s: Send, code: string): Promise<void> {
  const now = d.now();
  const latest = await d.db.prepare("SELECT id FROM claim_codes WHERE send_id = ? ORDER BY created_at DESC, id DESC LIMIT 1").bind(s.id).first<{ id: string }>();
  // The try is spent before the comparison, in one statement, so parallel guesses can't share it.
  const spent = latest && (await d.db.prepare("UPDATE claim_codes SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND used_at IS NULL AND expires_at > ?").bind(latest.id, CODE.tries, now).run()).meta.changes;
  if (!spent) throw new UserError("CODE_DEAD", "That code has expired. Ask for a new one.", 409);
  if (!sameText(code.replace(/\s/g, ""), await claimCode(d.cfg.secret, latest.id))) throw new UserError("CODE_WRONG", "That code isn't right.");
  const used = await d.db.prepare("UPDATE claim_codes SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(now, latest.id).run();
  if (!used.meta.changes) throw new UserError("CODE_DEAD", "That code has been used. Ask for a new one.", 409);
  const fresh = await mustSend(d, s.id);
  if (fresh.status !== "waiting") return; // coming back to check on it, or to fix an account
  await commit(d, [move(d, s.id, "claimed")]);
  const p = (await getPerson(d, s.person_id))!;
  if (p.destination_id) await settlePerson(d, p); // claimed another payment since this one was sent
}

// Bachs' own sandbox accounts for testing an answer. This app only runs on the sandbox. They are not real banks, so no name comes back.
const TEST_BANKS = [{ code: "999", name: "Test bank: pays (0001112223)" }, { code: "998", name: "Test bank: rejects (0001112224)" }];
export const bankList = async (d: Deps) => [...(await d.bachs.banks()).toSorted((a, b) => a.name.localeCompare(b.name)), ...TEST_BANKS];

const asked = async <T,>(call: () => Promise<T>): Promise<T> => {
  try { return await call(); } catch (e) {
    if (e instanceof BachsRefused && e.code === "email_not_persons_own") throw new UserError("OWN_EMAIL", "This email belongs to the business paying you. Ask them to send to your personal email.");
    if (e instanceof BachsRefused && e.status === 400) throw new UserError("BAD_ACCOUNT", "That bank didn't accept the account number. Check it and try again.");
    if (e instanceof BachsUnknown || e instanceof BachsRefused) throw new UserError("TRY_AGAIN", "We couldn't reach the bank. Try again in a moment.", 409);
    throw e;
  }
};
export interface Found { bank: string; bankName: string; number: string; holder: string | null }

/** Show the person whose account it is before anything is saved. Capped, so this can't be used to look up strangers. */
export async function findBank(d: Deps, s: Send, bank: string, typed: string): Promise<Found> {
  if (!["claimed", "failed", "review"].includes(s.status)) throw new UserError("CLOSED", "There's nothing to add for this payment.", 409);
  const number = typed.replace(/\s/g, "");
  if (!/^\d{10}$/.test(number)) throw new UserError("BAD_ACCOUNT", "An account number has 10 digits.");
  const known = (await asked(() => bankList(d))).find((b) => b.code === bank);
  if (!known) throw new UserError("BAD_ACCOUNT", "Choose your bank.");
  const spent = await d.db.prepare("UPDATE sends SET bank_checks = bank_checks + 1 WHERE id = ? AND bank_checks < 20").bind(s.id).run();
  if (!spent.meta.changes) throw new UserError("TOO_MANY", "Too many tries. Ask the person paying you to send it again.", 429);
  const r = await asked(() => d.bachs.lookUp(bank, number));
  if (!r.resolved && r.lookup_supported) throw new UserError("BAD_ACCOUNT", "We couldn't find that account. Check the bank and the number.");
  return { bank, bankName: known.name, number, holder: r.account_name?.trim() || null };
}

/** The person said yes, that's mine. Save it with Bachs and move their waiting payments on. */
export async function addBank(d: Deps, s: Send, bank: string, typed: string): Promise<void> {
  const f = await findBank(d, s, bank, typed);
  const p = (await getPerson(d, s.person_id))!;
  await asked(async () => {
    let account = p.bachs_account_id;
    if (!account) {
      account = (await d.bachs.createPerson({ id: p.id, email: p.email, name: p.name })).id;
      await d.db.prepare("UPDATE people SET bachs_account_id = ? WHERE id = ? AND bachs_account_id IS NULL").bind(account, p.id).run();
      account = (await getPerson(d, p.id))!.bachs_account_id!;
    }
    const saved = await d.bachs.addBank(account, f.bank, f.number);
    await syncBank(d, account, saved.id);
  });
}

/** Read the person's account from Bachs (never from the browser), then move their waiting payments on. */
export async function syncBank(d: Deps, bachsAccount: string, preferred?: string): Promise<void> {
  const p = await d.db.prepare("SELECT * FROM people WHERE bachs_account_id = ?").bind(bachsAccount).first<Person>();
  if (!p) return;
  const usable = (await d.bachs.destinations(bachsAccount)).filter((x) => x.type === "bank_account" && x.currency === "NGN" && x.status === "approved" && x.is_usable !== false);
  const pick = usable.find((x) => x.id === preferred) ?? usable.find((x) => x.id === p.destination_id) ?? usable[0];
  if (!pick) return;
  await d.db.prepare("UPDATE people SET destination_id = ?, holder_name = ?, account_last4 = ? WHERE id = ?")
    .bind(pick.id, pick.account_name?.trim() || null, pick.account_number?.slice(-4) ?? null, p.id).run();
  await settlePerson(d, (await getPerson(d, p.id))!, pick.id !== p.destination_id);
}

async function settlePerson(d: Deps, p: Person, changed = false) {
  const open = (await d.db.prepare("SELECT * FROM sends WHERE person_id = ? AND status IN ('claimed','failed','review') LIMIT 100").bind(p.id).all<Send>()).results;
  for (const s of open) {
    const ok = holderOk(p, s.typed_name);
    const ask = queue(d, "review", s.id, `${s.attempt}:${p.destination_id}`);
    if (s.status === "claimed") await commit(d, ok ? [move(d, s.id, "sending", { next_at: d.now(), ...to(p) })] : [move(d, s.id, "review"), ask], "ignore");
    else if (s.status === "failed" && changed) await commit(d, ok ? [nextAttempt(d, s, "sending", p)] : [nextAttempt(d, s, "review", p), ask], "ignore");
    else if (s.status === "review" && changed) await commit(d, ok ? [move(d, s.id, "sending", { next_at: d.now(), ...to(p) })] : [ask], "ignore");
    else continue;
    await advance(d, s.id);
  }
}

// ── Moving the money ─────────────────────────────────────────────────────────

/** Take a send as far as it can go now. Safe to call at any time, twice, or from two workers. */
export async function advance(d: Deps, id: string): Promise<void> {
  // Whoever is refused the lock leaves it to the holder, or to the next tick if the holder died. Longer than every
  // call below timing out in turn (4 x 15 s).
  const lock = d.now() + 2 * MIN;
  const s = await d.db.prepare("UPDATE sends SET locked_until = ? WHERE id = ? AND status IN ('sending','returning') AND locked_until <= ? RETURNING *").bind(lock, id, d.now()).first<Send>();
  if (!s) return;
  try {
    await step(d, s);
  } finally {
    await d.db.prepare("UPDATE sends SET locked_until = 0 WHERE id = ? AND locked_until = ?").bind(id, lock).run();
  }
}

async function step(d: Deps, s: Send): Promise<void> {
  try {
    if (s.status === "sending") await pay(d, s);
    else await pullBack(d, s);
  } catch (e) {
    if (e instanceof BachsUnknown) return later(d, s, e.message);
    if (e instanceof BachsRefused) {
      // A refused pull-back must be seen and retried; a refused payment stops and goes back to the sender.
      if (s.status === "returning") return later(d, s, e.message);
      await fail(d, (await getSend(d, s.id))!, e.message);
      return;
    }
    throw e;
  }
}

const later = async (d: Deps, s: Send, why: string) => {
  const wait = Math.min(30 * MIN, 5_000 * 2 ** Math.min(s.tries, 9));
  await d.db.prepare("UPDATE sends SET tries = tries + 1, next_at = ?, last_error = ? WHERE id = ? AND status = ?").bind(d.now() + wait, why.slice(0, 300), s.id, s.status).run();
};

async function pay(d: Deps, s: Send) {
  const p = (await getPerson(d, s.person_id))!;
  const account = p.bachs_account_id!;

  if (!s.transfer_id) {
    const group = s.id;
    const earlier = s.transfer_started_at ? await d.bachs.findTransfer(account, group) : null;
    if (!earlier) await d.db.prepare("UPDATE sends SET transfer_started_at = COALESCE(transfer_started_at, ?) WHERE id = ?").bind(d.now(), s.id).run();
    const t = earlier ?? (await d.bachs.transfer({ to: account, amount: toNaira(s.amount), group, description: `Silos ${s.id}` }));
    await d.db.batch([
      d.db.prepare("UPDATE sends SET transfer_id = ? WHERE id = ? AND transfer_id IS NULL").bind(t.id, s.id),
      entry(d, { key: `${s.id}:transfer`, from: "held", to: "transit", amount: s.amount, sendId: s.id, memo: `On its way to ${s.typed_name}` }, true),
    ]);
  }

  const reference = payoutRef(s);
  const earlier = s.payout_started_at ? await d.bachs.findPayout(account, reference) : null;
  if (!earlier) await d.db.prepare("UPDATE sends SET payout_started_at = COALESCE(payout_started_at, ?) WHERE id = ? AND attempt = ?").bind(d.now(), s.id, s.attempt).run();
  const out = earlier ?? (await d.bachs.payout({ account, destination: s.dest_id!, amount: toNaira(s.amount), reference, narration: narration(d.cfg.senderName) }));
  await applyPayout(d, s.id, s.attempt, out);
}

export const payoutRef = (s: { id: string; attempt: number }) => `${s.id}-${s.attempt}`;
const narration = (name: string) => name.replace(/[^\w .-]/g, "").slice(0, 15).trim() || "Payment";

/** One place decides what a payout means, whether we hear by response, by lookup or by webhook. */
export async function applyPayout(d: Deps, id: string, attempt: number, out: Pick<Payout, "id" | "status" | "failure_reason">) {
  const s = await getSend(d, id);
  if (!s || s.status !== "sending" || s.attempt !== attempt) return; // finished already, or an older attempt
  await d.db.batch([
    d.db.prepare("UPDATE sends SET payout_id = ?, next_at = ?, last_error = NULL WHERE id = ? AND attempt = ? AND status = 'sending'").bind(out.id, d.now() + 2 * MIN, id, attempt),
    // A webhook can beat our own transfer record, so make sure that step is in the ledger too.
    entry(d, { key: `${id}:transfer`, from: "held", to: "transit", amount: s.amount, sendId: id, memo: `On its way to ${s.typed_name}` }, true),
    entry(d, { key: `${id}:fee:${attempt}`, from: "held", to: "fees_pending", amount: s.fee, sendId: id, memo: "Payout fee" }, true),
  ]);
  if (out.status === "completed") {
    await commit(d, [
      move(d, id, "paid"),
      entry(d, { key: `${id}:paid`, from: "transit", to: "outside:out", amount: s.amount, sendId: id, memo: `Paid to ${s.typed_name}` }),
      entry(d, { key: `${id}:fee:final`, from: "fees_pending", to: "outside:fees", amount: s.fee, sendId: id, memo: "Payout fee" }),
      queue(d, "paid", id), queue(d, "paid_sender", id),
    ], "ignore");
  } else if (out.status === "failed") {
    await fail(d, (await getSend(d, id))!, out.failure_reason ?? "The payment was rejected.");
  }
}

async function fail(d: Deps, s: Send, why: string) {
  // Bachs gives the ₦50 back when a payout fails, but only if it had taken it.
  const feeTaken = !!s.payout_id;
  await commit(d, [
    move(d, s.id, "failed", { last_error: why.slice(0, 300) }),
    ...(feeTaken ? [entry(d, { key: `${s.id}:fee:${s.attempt}:back`, from: "fees_pending", to: "held", amount: s.fee, sendId: s.id, memo: "Payout fee returned" })] : []),
    queue(d, "failed_sender", s.id, String(s.attempt)),
    ...(feeTaken ? [queue(d, "fix_account", s.id, String(s.attempt))] : []),
  ], "ignore");
}

async function pullBack(d: Deps, s: Send) {
  const p = (await getPerson(d, s.person_id))!;
  const account = p.bachs_account_id;
  // The transfer may have gone through even though we never heard back. Look before calling it untouched.
  const sent = !!s.transfer_id || (!!s.transfer_started_at && !!account && !!(await d.bachs.findTransfer(account, s.id)));
  if (sent) {
    const group = `${s.id}-return`;
    const earlier = s.return_started_at ? await d.bachs.findTransfer(account!, group) : null;
    if (!earlier) {
      await d.db.prepare("UPDATE sends SET return_started_at = COALESCE(return_started_at, ?) WHERE id = ?").bind(d.now(), s.id).run();
      await d.bachs.transfer({ from: account!, to: "self", amount: toNaira(s.amount), group, description: `Silos ${s.id} returned` });
    }
  }
  await commit(d, [
    move(d, s.id, "returned"),
    ...(sent
      ? [entry(d, { key: `${s.id}:transfer`, from: "held", to: "transit", amount: s.amount, sendId: s.id, memo: `On its way to ${s.typed_name}` }, true),
         entry(d, { key: `${s.id}:return`, from: "transit", to: s.silo, amount: s.amount, sendId: s.id, memo: "Taken back" }),
         entry(d, { key: `${s.id}:return:fee`, from: "held", to: s.silo, amount: s.fee, sendId: s.id, memo: "Payout fee not used" })]
      : [release(d, s, "Taken back")]),
    ...((await wasEmailed(d, s.id)) ? [queue(d, "cancelled", s.id)] : []),
  ], "ignore");
}

// ── The clock ────────────────────────────────────────────────────────────────

/** Runs every minute: expire, remind, and push along anything still moving. One bad row never blocks the rest. */
export async function sweep(d: Deps): Promise<{ expired: number; advanced: number; errors: string[] }> {
  const now = d.now();
  const errors: string[] = [];
  let expired = 0;
  const old = (await d.db.prepare("SELECT * FROM sends WHERE status IN ('waiting','claimed','review') AND expires_at <= ? LIMIT 100").bind(now).all<Send>()).results;
  for (const s of old) {
    try {
      if (s.transfer_id) await commit(d, [move(d, s.id, "returning", { next_at: now })], "ignore");
      else if (await commit(d, [move(d, s.id, "expired"), release(d, s, "Not claimed in 7 days"), queue(d, "expired_sender", s.id)], "ignore")) expired++;
    } catch (e) { errors.push(`${s.id}: ${(e as Error).message}`); }
  }
  const soon = (await d.db.prepare("SELECT id FROM sends WHERE status = 'waiting' AND expires_at > ? AND expires_at <= ? LIMIT 100").bind(now, now + 2 * DAY).all<{ id: string }>()).results;
  for (const s of soon) await queue(d, "reminder", s.id).run();

  const due = (await d.db.prepare("SELECT id FROM sends WHERE status IN ('sending','returning') AND next_at <= ? ORDER BY next_at LIMIT 100").bind(now).all<{ id: string }>()).results;
  for (const s of due) {
    try { await advance(d, s.id); } catch (e) { errors.push(`${s.id}: ${(e as Error).message}`); }
  }
  return { expired, advanced: due.length, errors };
}
