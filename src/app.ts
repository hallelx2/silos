import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { readDraft, reply } from "./chat";
import { claimPage, messagePage } from "./claim-page";
import { claimSession, sameText } from "./crypto";
import { moveBetweenSilos, setSplit, silos, splitRule } from "./ledger";
import { deliverMail } from "./mail";
import { MoneyError, parseNaira } from "./money";
import { bankPage, cancelSend, confirmHolder, createSend, getPerson, getSend, openClaim, requestCode, retrySend, syncBank, verifyCode } from "./sends";
import { UserError, type Deps, type Send } from "./types";
import { chooseUsername, findUsername } from "./usernames";
import { dayItems, lastSplit, openSends, payees, week } from "./views";
import { handleEvent, verifySignature } from "./webhooks";

export interface AppOptions { ownerToken: string; webhookSecret: string }
const SESSION_MS = 30 * 60_000;

export function createApp(d: Deps, o: AppOptions) {
  if (o.ownerToken.length < 24 || o.webhookSecret.length < 16 || d.cfg.secret.length < 32) throw new Error("OWNER_TOKEN, BACHS_WEBHOOK_SECRET or APP_SECRET is missing or too short");
  const app = new Hono();
  app.use(bodyLimit({ maxSize: 256 * 1024 }));
  app.use(async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer"); // the claim link carries a token
    c.header("x-content-type-options", "nosniff");
    c.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://connect.bachs.io; frame-ancestors 'none'; base-uri 'none'");
  });
  app.onError((e, c) => {
    const known = e instanceof UserError ? e : e instanceof MoneyError ? new UserError("BAD_AMOUNT", "Check the amount.") : null;
    if (!known) console.error(c.req.method, c.req.path, e.message);
    const status = known?.status ?? 500;
    const message = known?.message ?? "Something went wrong. Nothing was sent twice. Try again.";
    return c.req.path.startsWith("/claim/") ? c.html(messagePage(d.cfg.senderName, message), status) : c.json({ error: known?.code ?? "INTERNAL", message }, status);
  });
  // Emails go out right after the change; the clock picks up anything this misses.
  const mail = async () => { try { await deliverMail(d); } catch (e) { console.error("mail", (e as Error).message); } };

  // ── The sender's API ──
  const api = new Hono();
  api.use(async (c, next) => {
    const got = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!sameText(got, o.ownerToken)) throw new UserError("SIGN_IN", "Sign in first.", 401);
    await next();
  });
  const body = async <T,>(c: Context) => { try { return (await c.req.json()) as T; } catch { throw new UserError("BAD_JSON", "The request body isn't valid."); } };
  const need = (v: unknown) => { if (typeof v !== "string") throw new UserError("BAD_REQUEST", "Something is missing from the request."); return v; };
  const show = async (s: Send) => {
    const p = (await getPerson(d, s.person_id))!;
    return { id: s.id, status: s.status, amount: s.amount, fee: s.fee, silo: s.silo, name: s.typed_name, email: p.email, username: p.username, note: s.note,
      ...(s.status !== "review" && s.dest_id ? { holder_name: s.dest_holder, account_last4: s.dest_last4 } : { holder_name: p.holder_name, account_last4: p.account_last4 }),
      last_error: s.last_error, created_at: s.created_at, expires_at: s.expires_at };
  };

  api.get("/state", async (c) => {
    const held = await d.db.prepare("SELECT balance FROM accounts WHERE code = 'held'").first<{ balance: number }>();
    const waiting = await d.db.prepare("SELECT COUNT(*) AS n FROM inflows WHERE status = 'pending'").first<{ n: number }>();
    const stuckMail = await d.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'dead'").first<{ n: number }>();
    return c.json({ sender: d.cfg.senderName, silos: await silos(d), split: await splitRule(d), last_in: await lastSplit(d), set_aside: held!.balance, payments_waiting: waiting!.n, emails_failed: stuckMail!.n });
  });
  // Shown before the sender approves, so they see who a username belongs to.
  api.get("/people/:username", async (c) => {
    const p = await findUsername(d, c.req.param("username"));
    return c.json({ username: p.username, name: p.name, holder_name: p.holder_name, account_last4: p.account_last4 });
  });
  api.get("/people", async (c) => c.json({ people: await payees(d) }));
  api.get("/week", async (c) => c.json(await week(d)));
  api.get("/day/:day", async (c) => {
    const day = Number(c.req.param("day"));
    if (!Number.isInteger(day) || day < 0 || day > 100_000) throw new UserError("BAD_DAY", "That day isn't valid.");
    return c.json(await dayItems(d, day));
  });
  // Reads only. What it proposes is carried out by the endpoints below, after the owner approves.
  api.post("/chat", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const people = (await payees(d)).map((p) => ({ name: p.name, email: p.email, username: p.username, ready: p.ready }));
    return c.json(reply(need(b.text), readDraft(b.draft), { silos: await silos(d), split: await splitRule(d), people, open: await openSends(d) }));
  });
  api.post("/moves", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    await moveBetweenSilos(d, { key: need(b.key), from: need(b.from), to: need(b.to), amount: parseNaira(need(b.amount)) });
    return c.json({ silos: await silos(d) });
  });
  api.put("/split", async (c) => {
    const b = await body<{ shares?: { silo: string; bps: number }[] }>(c);
    if (!Array.isArray(b.shares)) throw new UserError("BAD_SPLIT", "The split must add up to exactly 100%.");
    await setSplit(d, b.shares);
    return c.json({ ok: true });
  });
  api.get("/sends", async (c) => {
    const [at, id] = (c.req.query("before") ?? "").split("_at_");
    const rows = (await d.db.prepare("SELECT * FROM sends WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT 30")
      .bind(at ? Number(at) : Number.MAX_SAFE_INTEGER, id ?? "").all<Send>()).results;
    const last = rows.at(-1);
    return c.json({ sends: await Promise.all(rows.map(show)), before: rows.length === 30 ? `${last!.created_at}_at_${last!.id}` : null });
  });
  api.post("/sends", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const s = await createSend(d, { key: need(b.key), to: need(b.to), name: b.name === undefined ? undefined : need(b.name), silo: need(b.silo), amount: parseNaira(need(b.amount)), note: b.note === undefined ? "" : need(b.note) });
    await mail();
    return c.json(await show(s), 201);
  });
  api.get("/sends/:id", async (c) => {
    const s = await getSend(d, c.req.param("id"));
    if (!s) throw new UserError("NOT_FOUND", "We couldn't find that payment.", 404);
    const steps = (await d.db.prepare("SELECT memo, from_account, to_account, amount, at FROM entries WHERE send_id = ? ORDER BY id").bind(s.id).all()).results;
    return c.json({ ...(await show(s)), steps });
  });
  api.post("/sends/:id/cancel", async (c) => { const s = await cancelSend(d, c.req.param("id")); await mail(); return c.json(await show(s)); });
  api.post("/sends/:id/retry", async (c) => { const s = await retrySend(d, c.req.param("id")); await mail(); return c.json(await show(s)); });
  api.post("/sends/:id/confirm", async (c) => {
    const s = await confirmHolder(d, c.req.param("id"), need((await body<Record<string, unknown>>(c)).holder_name));
    await mail();
    return c.json(await show(s));
  });
  app.route("/api", api);

  // ── The person's claim page. Opening it changes nothing, because mail scanners open links too. ──
  const claim = async (c: Context) => openClaim(d, c.req.param("id")!, c.req.query("t") ?? "");
  const here = (c: Context, s: Send, extra = "") => `/claim/${s.id}?t=${encodeURIComponent(c.req.query("t")!)}${extra}`;
  const signedIn = async (c: Context, s: Send) => {
    const [exp, sig] = (getCookie(c, `claim_${s.id}`) ?? "").split(".");
    return !!exp && !!sig && Number(exp) > d.now() && sameText(sig, await claimSession(d.cfg.secret, s.id, Number(exp)));
  };
  const page = async (c: Context, s: Send, view: { codeSent?: boolean; error?: string } = {}) => {
    const fresh = (await getSend(d, s.id))!;
    const inside = await signedIn(c, s);
    const p = inside ? await getPerson(d, s.person_id) : null; // account details only after the code
    return c.html(claimPage({ cfg: d.cfg, send: fresh, person: p, signedIn: inside, action: (path) => here(c, s).replace(`/claim/${s.id}`, `/claim/${s.id}${path}`), ...view }), view.error ? 400 : 200);
  };
  app.get("/claim/:id", async (c) => page(c, await claim(c), { codeSent: c.req.query("code") === "sent" }));
  app.post("/claim/:id/code", async (c) => {
    const s = await claim(c);
    await requestCode(d, s);
    await mail();
    return c.redirect(here(c, s, "&code=sent"), 303);
  });
  app.post("/claim/:id/verify", async (c) => {
    const s = await claim(c);
    try {
      await verifyCode(d, s, String((await c.req.parseBody()).code ?? ""));
    } catch (e) {
      if (e instanceof UserError && e.code.startsWith("CODE_")) return page(c, s, { codeSent: e.code === "CODE_WRONG", error: e.message });
      throw e;
    }
    const exp = d.now() + SESSION_MS;
    setCookie(c, `claim_${s.id}`, `${exp}.${await claimSession(d.cfg.secret, s.id, exp)}`, { httpOnly: true, secure: d.cfg.appUrl.startsWith("https:"), sameSite: "Lax", path: `/claim/${s.id}`, maxAge: SESSION_MS / 1000 });
    await mail();
    return c.redirect(here(c, s), 303);
  });
  app.post("/claim/:id/bank", async (c) => {
    const s = await claim(c);
    if (!(await signedIn(c, s))) return c.redirect(here(c, s), 303);
    return c.redirect(await bankPage(d, s, `${d.cfg.appUrl}${here(c, s).replace(`/claim/${s.id}`, `/claim/${s.id}/back`)}`), 303);
  });
  app.post("/claim/:id/username", async (c) => {
    const s = await claim(c);
    if (!(await signedIn(c, s))) return c.redirect(here(c, s), 303);
    try {
      await chooseUsername(d, (await getPerson(d, s.person_id))!, String((await c.req.parseBody()).username ?? ""));
    } catch (e) {
      if (e instanceof UserError) return page(c, s, { error: e.message });
      throw e;
    }
    return c.redirect(here(c, s), 303);
  });
  // Coming back proves nothing, so ask Bachs what was saved.
  app.get("/claim/:id/back", async (c) => {
    const s = await claim(c);
    const p = await getPerson(d, s.person_id);
    if (p?.bachs_account_id) { try { await syncBank(d, p.bachs_account_id); } catch (e) { console.error("sync", (e as Error).message); } }
    await mail();
    return c.redirect(here(c, s), 303);
  });

  app.post("/webhooks/bachs", async (c) => {
    const raw = await c.req.text();
    if (!(await verifySignature(c.req.header("x-bachs-signature-v2") ?? null, raw, o.webhookSecret, d.now()))) return c.json({ error: "BAD_SIGNATURE" }, 400);
    const result = await handleEvent(d, JSON.parse(raw));
    await mail();
    return c.json({ result });
  });
  return app;
}
