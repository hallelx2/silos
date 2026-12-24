import { BachsRefused, BachsUnknown } from "./bachs";
import { newId } from "./crypto";
import { esc } from "./mail";
import { formatNaira, toNaira } from "./money";
import { isDuplicate } from "./ledger";
import { shell } from "./claim-page";
import { UserError, type Deps } from "./types";

export interface PayRequest { id: string; name: string; amount: number; note: string; status: "open" | "paid" | "cancelled"; charge_id: string | null; checkout_n: number; checkout_url: string | null; checkout_until: number; created_at: number; paid_at: number | null }
export const REQUEST_REF = /^(req_[a-z0-9]+)-\d+$/;
const MINUTES = 1440; // the longest a Bachs checkout may last

export const getRequest = (d: Deps, id: string) => d.db.prepare("SELECT * FROM requests WHERE id = ?").bind(id).first<PayRequest>();
const must = async (d: Deps, id: string) => { const r = await getRequest(d, id); if (!r) throw new UserError("NOT_FOUND", "We couldn't find that request.", 404); return r; };
export const listRequests = async (d: Deps) => (await d.db.prepare("SELECT * FROM requests ORDER BY created_at DESC, id DESC LIMIT 50 /* scan-ok: newest 50, read by index */").all<PayRequest>()).results;

export async function createRequest(d: Deps, i: { key: string; name: string; amount: number; note: string }): Promise<PayRequest> {
  const name = i.name.trim().replace(/\s+/g, " "), note = i.note.trim(), now = d.now();
  if (!name || name.length > 80) throw new UserError("BAD_NAME", "Enter who will pay.");
  if (!note || note.length > 140) throw new UserError("NO_REASON", "Say what the payment is for, in under 140 characters.");
  if (!i.key || i.key.length > 100) throw new UserError("BAD_KEY", "Missing request key.");
  if (i.amount < 10_000) throw new UserError("BAD_AMOUNT", "The smallest amount you can ask for is ₦100.");
  const id = newId("req", now);
  try {
    await d.db.prepare("INSERT INTO requests (id, client_key, name, amount, note, created_at) VALUES (?,?,?,?,?,?)").bind(id, i.key, name, i.amount, note, now).run();
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    const old = await d.db.prepare("SELECT * FROM requests WHERE client_key = ?").bind(i.key).first<PayRequest>();
    if (!old || old.amount !== i.amount || old.name !== name) throw new UserError("KEY_REUSED", "That key was already used for a different request.", 409);
    return old;
  }
  return must(d, id);
}

export async function cancelRequest(d: Deps, id: string): Promise<PayRequest> {
  await d.db.prepare("UPDATE requests SET status = 'cancelled' WHERE id = ? AND status = 'open'").bind(id).run();
  const r = await must(d, id);
  if (r.status === "paid") throw new UserError("ALREADY_PAID", "They've already paid this.", 409);
  return r;
}

/** Everyone who taps gets the same checkout until it runs out, because the attempt number is the idempotency key. */
export async function openCheckout(d: Deps, id: string): Promise<string> {
  const r = await must(d, id);
  if (r.status !== "open") throw new UserError("NOT_OPEN", "This request is closed.", 409);
  if (r.checkout_url && r.checkout_until > d.now() + 5 * 60_000) return r.checkout_url;
  const n = r.checkout_n + 1, back = `${d.cfg.appUrl}/pay/${id}`;
  try {
    const c = await d.bachs.checkout({ reference: `${id}-${n}`, amount: toNaira(r.amount), back, minutes: MINUTES });
    if (!/^https:\/\//.test(c.checkout_url) && !c.checkout_url.startsWith(d.cfg.appUrl)) throw new BachsUnknown("unexpected checkout address");
    await d.db.prepare("UPDATE requests SET checkout_n = ?, checkout_url = ?, checkout_until = ? WHERE id = ? AND checkout_n = ?").bind(n, c.checkout_url, Date.parse(c.expires_at) || d.now(), id, r.checkout_n).run();
    return c.checkout_url;
  } catch (e) {
    if (!(e instanceof BachsUnknown || e instanceof BachsRefused)) throw e;
    console.error("checkout", id, e.message);
    throw new UserError("TRY_AGAIN", "The payment page didn't open. You haven't been charged. Try again in a minute.", 409);
  }
}

/** Called from the webhook. Less than the full amount still lands in the silos, but doesn't settle the request. */
export async function settleRequest(d: Deps, reference: string | null, chargeId: string, paid: number) {
  const id = REQUEST_REF.exec(reference ?? "")?.[1];
  if (id) await d.db.prepare("UPDATE requests SET status = 'paid', charge_id = ?, paid_at = ? WHERE id = ? AND status IN ('open','cancelled') AND amount <= ?").bind(chargeId, d.now(), id, paid).run();
}

export async function payPage(d: Deps, id: string, returned: boolean): Promise<string> {
  const r = await must(d, id), from = d.cfg.senderName;
  const head = `<p class="from">${esc(from)}</p><p class="sum"><i>₦</i>${esc(formatNaira(r.amount).slice(1))}</p><p>For ${esc(r.note)}</p>`;
  if (r.status === "paid") return shell(`Paid to ${from}`, `${head}<p>Paid. Thank you.</p><p class="quiet">Reference ${esc(r.id)}</p>`);
  if (r.status === "cancelled") return shell(from, `${head}<p>${esc(from)} closed this request. You don't need to pay it.</p>`);
  if (returned) return shell(from, `${head}<p>Checking your payment. This page updates by itself.</p><form method="post" action="/pay/${esc(id)}"><button class="plain">I haven't paid yet</button></form>`, true);
  return shell(`${formatNaira(r.amount)} to ${from}`, `${head}<form method="post" action="/pay/${esc(id)}"><p class="quiet">You'll pay on a page run by Bachs, our payment provider.</p><button>Pay ${esc(formatNaira(r.amount))}</button></form>`);
}
