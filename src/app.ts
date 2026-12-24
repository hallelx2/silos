import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { readDraft, reply } from "./chat";
import { claimPage, messagePage } from "./claim-page";
import { claimSession, sameText } from "./crypto";
import { addSilo, moveBetweenSilos, setSplit, silos, splitRule } from "./ledger";
import { deliverMail, letters } from "./mail";
import { MoneyError, parseNaira } from "./money";
import { addBank, bankList, cancelSend, confirmHolder, createSend, findBank, getPerson, getSend, openClaim, requestCode, retrySend, verifyCode, type Found } from "./sends";
import { UserError, type Deps, type Send } from "./types";
import { changeCard, createCard, listCards, removeCard } from "./cards";
import { payday, putOnPayroll, runPayday, setPayday, takeOffPayroll } from "./payday";
import { cancelRequest, createRequest, ELEMENTS, listRequests, openCheckout, payPage, type PayRequest } from "./requests";
import { createRule, listRules, removeRule, runRules, setRule } from "./rules";
import { BachsRefused } from "./bachs";
import { chooseUsername, findUsername } from "./usernames";
import { dayItems, lastSplit, openSends, payees, siloEntries, week } from "./views";
import { handleEvent, verifySignature } from "./webhooks";

export interface AppOptions { ownerToken: string; webhookSecret: string }
const SESSION_MS = 30 * 60_000;
const OWNER = "silos_owner", OWNER_MS = 12 * 3_600_000;

export function createApp(d: Deps, o: AppOptions) {
  if (o.ownerToken.length < 24 || o.webhookSecret.length < 16 || d.cfg.secret.length < 32) throw new Error("OWNER_TOKEN, BACHS_WEBHOOK_SECRET or APP_SECRET is missing or too short");
  const app = new Hono();
  app.use(bodyLimit({ maxSize: 256 * 1024 }));
  app.use(async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer"); // the claim link carries a token
    c.header("x-content-type-options", "nosniff");
    // Only the payment page runs scripts: ours, and Bachs' for the card boxes.
    const pay = c.req.path.startsWith("/pay/") ? ` script-src 'self' ${ELEMENTS}; frame-src ${ELEMENTS}; connect-src 'self' ${ELEMENTS} https://sandbox-api.bachs.io; img-src data: ${ELEMENTS};` : "";
    c.header("content-security-policy", `default-src 'none';${pay} style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
  });
  app.onError((e, c) => {
    const known = e instanceof UserError ? e : e instanceof MoneyError ? new UserError("BAD_AMOUNT", "Check the amount.") : null;
    if (!known) console.error(c.req.method, c.req.path, e.message);
    const status = known?.status ?? 500;
    const message = known?.message ?? "Something went wrong. Nothing was sent twice. Try again.";
    return /^\/(claim|pay)\//.test(c.req.path) ? c.html(messagePage(d.cfg.senderName, message), status) : c.json({ error: known?.code ?? "INTERNAL", message }, status);
  });
  // Rules and emails follow right after a change; the clock picks up anything this misses.
  const mail = async () => {
    try { await runRules(d); } catch (e) { console.error("rules", (e as Error).message); }
    try { await deliverMail(d); } catch (e) { console.error("mail", (e as Error).message); }
  };

  // ── Signing in: the owner's key, once, for a cookie the page can't read ──
  app.post("/session", async (c) => {
    if (c.req.header("origin") !== new URL(d.cfg.appUrl).origin) throw new UserError("SIGN_IN", "Sign in from the app.", 401);
    const b = (await c.req.json().catch(() => ({}))) as { token?: unknown };
    if (typeof b.token !== "string" || !sameText(b.token, o.ownerToken)) throw new UserError("SIGN_IN", "That key isn't right.", 401);
    await signIn(c);
    return c.json({ ok: true });
  });
  app.delete("/session", (c) => { setCookie(c, OWNER, "", { path: "/api", maxAge: 0 }); return c.json({ ok: true }); });
  const signIn = async (c: Context) => {
    const exp = d.now() + OWNER_MS;
    setCookie(c, OWNER, `${exp}.${await claimSession(d.cfg.secret, "owner", exp)}`, { httpOnly: true, secure: d.cfg.appUrl.startsWith("https:"), sameSite: "Strict", path: "/api", maxAge: OWNER_MS / 1000 });
  };

  // ── The sender's API ──
  const api = new Hono();
  api.use(async (c, next) => {
    const got = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    const [exp, sig] = (getCookie(c, OWNER) ?? "").split(".");
    // A browser sends the cookie by itself, so a change must also come from our own page.
    const ours = c.req.method === "GET" || c.req.header("origin") === new URL(d.cfg.appUrl).origin;
    const cookie = !!exp && !!sig && ours && Number(exp) > d.now() && sameText(sig, await claimSession(d.cfg.secret, "owner", Number(exp)));
    if (!cookie && !sameText(got, o.ownerToken)) throw new UserError("SIGN_IN", "Sign in first.", 401);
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
  api.get("/inbox", async (c) => c.json({ letters: await letters(d) }));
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
    const list = await silos(d);
    return c.json(reply(need(b.text), readDraft(b.draft, list.map((s) => s.code)), { silos: list, split: await splitRule(d), people, open: await openSends(d) }));
  });
  api.post("/moves", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    await moveBetweenSilos(d, { key: need(b.key), from: need(b.from), to: need(b.to), amount: parseNaira(need(b.amount)) });
    await mail();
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
    const s = await createSend(d, { key: `app:${need(b.key)}`, to: need(b.to), name: b.name === undefined ? undefined : need(b.name), silo: need(b.silo), amount: parseNaira(need(b.amount)), note: b.note === undefined ? "" : need(b.note) });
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

  api.post("/silos", async (c) => { await addSilo(d, need((await body<Record<string, unknown>>(c)).name)); return c.json({ silos: await silos(d) }, 201); });
  api.get("/silos/:code/entries", async (c) => {
    const before = c.req.query("before");
    if (before !== undefined && !/^\d{1,15}$/.test(before)) throw new UserError("BAD_REQUEST", "That page isn't valid.");
    return c.json(await siloEntries(d, c.req.param("code"), before ? Number(before) : undefined));
  });

  api.get("/rules", async (c) => c.json({ rules: await listRules(d) }));
  api.post("/rules", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const sum = (v: unknown) => (v === undefined ? undefined : parseNaira(need(v)));
    const r = await createRule(d, { kind: need(b.kind), from: need(b.from), to: need(b.to), floor: sum(b.floor), target: sum(b.target), amount: sum(b.amount), day: b.day as number | undefined });
    await mail();
    return c.json(r, 201);
  });
  api.patch("/rules/:id", async (c) => { const r = await setRule(d, c.req.param("id"), (await body<{ active?: unknown }>(c)).active === true); await mail(); return c.json(r); });
  api.delete("/rules/:id", async (c) => { await removeRule(d, c.req.param("id")); return c.json({ ok: true }); });

  api.get("/payday", async (c) => c.json(await payday(d)));
  api.put("/payday", async (c) => { const b = await body<Record<string, unknown>>(c); await setPayday(d, { day: b.day as number, silo: need(b.silo) }); return c.json(await payday(d)); });
  api.post("/payday/people", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    await putOnPayroll(d, { to: need(b.to), name: b.name === undefined ? undefined : need(b.name), amount: parseNaira(need(b.amount)) });
    return c.json(await payday(d));
  });
  api.delete("/payday/people/:id", async (c) => { await takeOffPayroll(d, c.req.param("id")); return c.json(await payday(d)); });
  api.post("/payday/run", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    const r = await runPayday(d, { month: need(b.month), total: parseNaira(need(b.total)) });
    await mail();
    return c.json(r);
  });

  const link = (r: PayRequest) => ({ id: r.id, name: r.name, amount: r.amount, note: r.note, status: r.status, created_at: r.created_at, paid_at: r.paid_at, url: `${d.cfg.appUrl}/pay/${r.id}` });
  api.get("/requests", async (c) => c.json({ requests: (await listRequests(d)).map(link) }));
  api.post("/requests", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    return c.json(link(await createRequest(d, { key: need(b.key), name: need(b.name), amount: parseNaira(need(b.amount)), note: need(b.note) })), 201);
  });
  api.post("/requests/:id/cancel", async (c) => c.json(link(await cancelRequest(d, c.req.param("id")))));

  const number = async (get: () => Promise<unknown>) => {
    try { return await get(); } catch (e) {
      if (e instanceof BachsRefused) throw new UserError("NO_NUMBER", e.status === 403 ? "Bachs hasn't turned on account numbers for this business yet." : e.message, 409);
      throw e;
    }
  };
  api.get("/account-number", async (c) => c.json({ account: await number(() => d.bachs.accountNumber()) }));
  api.post("/account-number", async (c) => c.json({ account: await number(() => d.bachs.createAccountNumber()) }));

  api.get("/cards", async (c) => c.json({ preview: true, cards: await listCards(d) }));
  api.post("/cards", async (c) => { const b = await body<Record<string, unknown>>(c); return c.json(await createCard(d, { name: need(b.name), silo: need(b.silo), limit: parseNaira(need(b.limit)) }), 201); });
  api.patch("/cards/:id", async (c) => {
    const b = await body<Record<string, unknown>>(c);
    return c.json(await changeCard(d, c.req.param("id"), { frozen: typeof b.frozen === "boolean" ? b.frozen : undefined, limit: b.limit === undefined ? undefined : parseNaira(need(b.limit)) }));
  });
  api.delete("/cards/:id", async (c) => { await removeCard(d, c.req.param("id")); return c.json({ ok: true }); });
  app.route("/api", api);

  // ── The customer's page for a payment request ──
  app.get("/pay/:id", async (c) => c.html(await payPage(d, c.req.param("id"), c.req.query("done") === "1")));
  app.post("/pay/:id", async (c) => {
    try { return c.json({ secret: await openCheckout(d, c.req.param("id")) }); }
    catch (e) { if (e instanceof UserError) return c.json({ message: e.message }, e.status); throw e; }
  });

  // ── The person's claim page. Opening it changes nothing, because mail scanners open links too. ──
  const claim = async (c: Context) => openClaim(d, c.req.param("id")!, c.req.query("t") ?? "");
  const here = (c: Context, s: Send, extra = "") => `/claim/${s.id}?t=${encodeURIComponent(c.req.query("t")!)}${extra}`;
  const signedIn = async (c: Context, s: Send) => {
    const [exp, sig] = (getCookie(c, `claim_${s.id}`) ?? "").split(".");
    return !!exp && !!sig && Number(exp) > d.now() && sameText(sig, await claimSession(d.cfg.secret, s.id, Number(exp)));
  };
  const page = async (c: Context, s: Send, view: { codeSent?: boolean; error?: string; found?: Found; typed?: { bank: string; number: string } } = {}) => {
    const fresh = (await getSend(d, s.id))!;
    const inside = await signedIn(c, s);
    const p = inside ? await getPerson(d, s.person_id) : null; // account details only after the code
    const banks = inside && !view.found && ["claimed", "failed", "review"].includes(fresh.status) ? await bankList(d).catch(() => { view.error ??= "We couldn't load the banks. Refresh to try again."; return []; }) : [];
    return c.html(claimPage({ cfg: d.cfg, send: fresh, person: p, signedIn: inside, banks, action: (path) => here(c, s).replace(`/claim/${s.id}`, `/claim/${s.id}${path}`), ...view }), view.error ? 400 : 200);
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
    const f = await c.req.parseBody(), typed = { bank: String(f.bank ?? ""), number: String(f.number ?? "") };
    try {
      if (f.sure !== "1") return await page(c, s, { found: await findBank(d, s, typed.bank, typed.number) });
      await addBank(d, s, typed.bank, typed.number);
    } catch (e) {
      if (e instanceof UserError) return page(c, s, { error: e.message, typed });
      throw e;
    }
    await mail();
    return c.redirect(here(c, s), 303);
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
  app.post("/webhooks/bachs", async (c) => {
    const raw = await c.req.text();
    if (!(await verifySignature(c.req.header("x-bachs-signature-v2") ?? null, raw, o.webhookSecret, d.now()))) return c.json({ error: "BAD_SIGNATURE" }, 400);
    const result = await handleEvent(d, JSON.parse(raw));
    await mail();
    return c.json({ result });
  });
  return app;
}
