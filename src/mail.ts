import { claimCode, claimToken, newId } from "./crypto";
import { formatNaira } from "./money";
import type { Deps, Email, Mailer, Person, Send } from "./types";

export type MailKind = "claim" | "reminder" | "code" | "paid" | "fix_account" | "cancelled" // to the person
  | "review" | "paid_sender" | "failed_sender" | "expired_sender"; //                          to the sender

/** Goes in the same batch as the change it announces, so the two can never disagree. */
export function queue(d: Deps, kind: MailKind, sendId: string, ref = ""): D1PreparedStatement {
  const now = d.now();
  return d.db.prepare("INSERT INTO outbox (id, dedupe_key, kind, send_id, ref, next_at, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (dedupe_key) DO NOTHING")
    .bind(newId("eml", now), `${kind}:${sendId}${ref ? `:${ref}` : ""}`, kind, sendId, ref || null, now, now);
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim();

interface Copy { to: "person" | "sender"; subject: string; amount?: string; lines: string[]; code?: string; button?: [string, string]; foot?: string }

export async function render(d: Deps, kind: MailKind, s: Send, p: Person, ref: string | null): Promise<Omit<Email, "key">> {
  const amount = formatNaira(s.amount);
  const from = d.cfg.senderName;
  const who = s.typed_name;
  const link = `${d.cfg.appUrl}/claim/${s.id}?t=${await claimToken(d.cfg.secret, s.id)}`;
  const view = `${d.cfg.appUrl}/sends/${s.id}`;
  const day = new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "long", timeZone: "Africa/Lagos" }).format(s.expires_at);
  const forWhat = s.note ? [`For: ${s.note}`] : [];
  const safe = "We will never ask for your password, PIN or BVN. If you weren't expecting this, ignore it.";
  const last4 = s.dest_last4 ?? p.account_last4;
  const holder = (kind === "review" ? p.holder_name : s.dest_holder ?? p.holder_name) ?? "an account with no name on it";

  const copy: Copy = {
    claim: (): Copy => ({ to: "person", subject: `${from} sent you ${amount}`, amount, lines: [`${from} sent you money.`, ...forWhat, "Tell us where to pay it. It takes about two minutes."], button: ["Claim your money", link], foot: `Claim it by ${day}. ${safe}` }),
    reminder: (): Copy => ({ to: "person", subject: `${amount} from ${from} is still waiting`, amount, lines: [`Claim it by ${day}, or it goes back to ${from}.`, ...forWhat], button: ["Claim your money", link], foot: safe }),
    code: (): Copy => ({ to: "person", subject: "Your claim code", lines: [`Enter this code to claim ${amount} from ${from}.`], foot: `It works for 10 minutes. Don't share it with anyone, including ${from}.` }),
    paid: (): Copy => ({ to: "person", subject: `${from} paid you ${amount}`, amount, lines: [`${from} paid you${last4 ? `, to your account ending ${last4}` : ""}.`, ...forWhat], foot: `Reference ${s.id}` }),
    fix_account: (): Copy => ({ to: "person", subject: `We couldn't pay you ${amount}`, amount, lines: ["The payment to your account was rejected. Your money is safe.", "Add your account again to try once more."], button: ["Add your account", link], foot: safe }),
    cancelled: (): Copy => ({ to: "person", subject: `${from} cancelled a payment to you`, lines: [`The ${amount} payment from ${from} was cancelled. You don't need to do anything.`], foot: `If you think this is a mistake, ask ${from}.` }),
    review: (): Copy => ({ to: "sender", subject: `Check the name before we pay ${who}`, amount, lines: [`You sent this to ${who}. The account they added belongs to ${holder}.`, "Nothing has been paid. Confirm it's the right person, or cancel."], button: ["Check the payment", view] }),
    paid_sender: (): Copy => ({ to: "sender", subject: `${who} received ${amount}`, amount, lines: [`Paid to ${holder}${last4 ? `, account ending ${last4}` : ""}.`, ...forWhat], button: ["See the receipt", view] }),
    failed_sender: (): Copy => ({ to: "sender", subject: `${amount} to ${who} didn't go through`, amount, lines: [s.last_error ?? "The payment was rejected.", s.payout_id ? `We've asked ${who} to add their account again. You can also take the money back.` : "You can try again or take the money back."], button: ["See the payment", view] }),
    expired_sender: (): Copy => ({ to: "sender", subject: `${who} didn't claim ${amount}`, amount, lines: ["It wasn't claimed in 7 days, so the money is back in your silo."], button: ["See the payment", view] }),
  }[kind]();
  if (kind === "code") copy.code = await claimCode(d.cfg.secret, ref!);

  const text = [copy.amount, ...copy.lines, copy.code, copy.button && `${copy.button[0]}: ${copy.button[1]}`, copy.foot].filter(Boolean).join("\n\n");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light"></head>
<body style="margin:0;background:#afa6d1;color:#232323;font:16px/1.5 Urbanist,-apple-system,Segoe UI,Roboto,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:20px"><tr><td style="padding:0;font-size:0;line-height:0;border-radius:20px 20px 0 0;overflow:hidden"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td height="14" width="40%" bgcolor="#7a40ff"></td><td width="30%" bgcolor="#abe39d"></td><td width="30%" bgcolor="#232323"></td></tr></table></td></tr><tr><td style="padding:28px 32px 32px">
<p style="margin:0 0 24px;font-weight:600">${esc(from)}</p>
${copy.amount ? `<p style="margin:0 0 16px;font-size:44px;line-height:1.1;font-weight:600;letter-spacing:-.03em"><span style="margin-right:.06em">₦</span>${esc(copy.amount.slice(1))}</p>` : ""}
${copy.lines.map((l) => `<p style="margin:0 0 12px">${esc(l)}</p>`).join("\n")}
${copy.code ? `<p style="margin:20px 0;font:600 36px/1 ui-monospace,Menlo,monospace;letter-spacing:.18em">${copy.code}</p>` : ""}
${copy.button ? `<p style="margin:24px 0 0"><a href="${esc(copy.button[1])}" style="display:inline-block;background:#7a40ff;color:#fff;text-decoration:none;font-weight:700;padding:16px 26px;border-radius:14px">${esc(copy.button[0])}</a></p>` : ""}
${copy.foot ? `<p style="margin:24px 0 0;color:#5c5c5c;font-size:14px">${esc(copy.foot)}</p>` : ""}
</td></tr></table></td></tr></table></body></html>`;
  return { to: copy.to === "person" ? p.email : d.cfg.ownerEmail, subject: oneLine(copy.subject).slice(0, 150), html, text };
}

const MAX_TRIES = 8;
/** Lease, deliver, mark. A lease lets a crashed delivery run again; the provider key stops a second copy. */
export async function deliverMail(d: Deps): Promise<{ sent: number; dead: number }> {
  const now = d.now();
  const due = (await d.db.prepare(`UPDATE outbox SET next_at = ?1, attempts = attempts + 1
    WHERE id IN (SELECT id FROM outbox WHERE status = 'pending' AND next_at <= ?2 ORDER BY next_at LIMIT 25) RETURNING id, kind, send_id, ref, attempts`)
    .bind(now + 2 * 60_000, now).all<{ id: string; kind: MailKind; send_id: string; ref: string | null; attempts: number }>()).results;
  let sent = 0;
  let dead = 0;
  for (const m of due) {
    try {
      const s = (await d.db.prepare("SELECT * FROM sends WHERE id = ?").bind(m.send_id).first<Send>())!;
      const p = (await d.db.prepare("SELECT * FROM people WHERE id = ?").bind(s.person_id).first<Person>())!;
      // An invitation that waited in the queue until after a cancel would only confuse.
      const stale = (m.kind === "claim" || m.kind === "reminder") && s.status !== "waiting";
      if (!stale) await d.mail.send({ ...(await render(d, m.kind, s, p, m.ref)), key: m.id });
      await d.db.prepare("UPDATE outbox SET status = 'sent', sent_at = ?, last_error = ? WHERE id = ? AND status = 'pending'").bind(d.now(), stale ? "skipped: no longer waiting" : null, m.id).run();
      sent++;
    } catch (e) {
      const gone = m.attempts >= MAX_TRIES;
      if (gone) dead++;
      await d.db.prepare("UPDATE outbox SET status = ?, next_at = ?, last_error = ? WHERE id = ? AND status = 'pending'")
        .bind(gone ? "dead" : "pending", d.now() + 30_000 * 2 ** m.attempts, String((e as Error).message).slice(0, 300), m.id).run();
    }
  }
  return { sent, dead };
}

export class ResendMailer implements Mailer {
  constructor(private readonly key: string, private readonly from: string) {}
  async send(m: Email) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json", "idempotency-key": m.key },
      body: JSON.stringify({ from: this.from, to: [m.to], subject: m.subject, html: m.html, text: m.text }),
    });
    if (!r.ok) throw new Error(`mail provider answered ${r.status}`);
  }
}

/** Used while no email service is connected: the signed-in owner reads the emails in the app. Sandbox only, because the text holds claim links and codes. */
export class TestInbox implements Mailer {
  constructor(private readonly db: D1Database, private readonly now: () => number) {}
  async send(m: Email) {
    await this.db.batch([
      this.db.prepare("INSERT INTO letters (key, to_addr, subject, text, at) VALUES (?,?,?,?,?) ON CONFLICT (key) DO NOTHING").bind(m.key, m.to, m.subject, m.text, this.now()),
      this.db.prepare("DELETE FROM letters WHERE at < ?").bind(this.now() - 14 * 86_400_000),
    ]);
  }
}
export const letters = async (d: Deps) => (await d.db.prepare("SELECT key, to_addr, subject, text, at FROM letters ORDER BY at DESC LIMIT 40 /* scan-ok: newest 40 by index */").all<{ key: string; to_addr: string; subject: string; text: string; at: number }>()).results;
