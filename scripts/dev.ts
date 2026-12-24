/**
 * The whole app on this laptop, no real money. Open http://localhost:4700 (controls at /dev). Emails go to a local inbox.
 *   bun run dev      a pretend Bachs in memory, no keys
 *   bun run sandbox  the real Bachs sandbox, with BACHS_API_KEY from .env. Bachs' own tool brings the webhooks in over an
 *                    outgoing connection, so nothing on this laptop is opened to the internet. Data stays in .data/
 * NAME=... puts your business name on it. FRAME=http://localhost:8768 lets that one page show the app inside itself (a slide deck).
 * The owner token never leaves the machine because the panel calls the app directly.
 */
import { mkdirSync } from "node:fs";
import { createApp } from "../src/app";
import { Bachs } from "../src/bachs";
import { FakeBachs } from "../src/fake-bachs";
import { TestD1 } from "../src/local-d1";
import { esc, TestInbox } from "../src/mail";
import { hmacHex } from "../src/crypto";
import { formatNaira, parseNaira } from "../src/money";
import { recordPayment } from "../src/requests";
import { expectedAtBachs } from "../src/ledger";
import { tick } from "../src/tick";
import type { Deps, Email } from "../src/types";

const port = Number(process.env.PORT ?? 4700);
const origin = `http://localhost:${port}`;
const name = process.env.NAME ?? "Northwind Labs", frame = /^http:\/\/localhost:\d+$/.exec(process.env.FRAME ?? "")?.[0];
const secret = () => crypto.randomUUID() + crypto.randomUUID();
const live = !!process.env.SANDBOX, key = process.env.BACHS_API_KEY ?? "", DATA = new URL("../.data/", import.meta.url).pathname;
if (live) mkdirSync(DATA, { recursive: true, mode: 0o700 });
const [token, hook] = [secret(), live ? await listen() : secret()];
const fake = new FakeBachs({ webhookSecret: hook, now: () => now() });
const letters = Bun.file(`${DATA}inbox.json`);
const inbox: (Email & { at: number })[] = live && (await letters.exists()) ? await letters.json() : [];
const db = new TestD1(live ? { file: `${DATA}sandbox.sqlite` } : {});
let ago = 0; // the seed below plays the past week through the real code
const now = () => Date.now() - ago;
const d: Deps = {
  db: db.asD1(), now, bachs: live ? new Bachs({ key }) : new Bachs({ key: "sk_sandbox_local_fake", fetch: fake.fetch }),
  mail: { send: async (m) => { await new TestInbox(db.asD1(), now).send(m); inbox.unshift({ ...m, at: now() }); if (live) await Bun.write(letters, JSON.stringify(inbox.slice(0, 200))); } },
  cfg: { appUrl: origin, secret: live ? await hmacHex(key, "silos app secret") : secret(), senderName: name, ownerEmail: "founder@northwind.example", ownDomains: ["northwind.example"] },
};
const app = createApp(d, { ownerToken: token, webhookSecret: hook });
const hooks = () => fake.deliver(async (body, sig) => app.request("/webhooks/bachs", { method: "POST", body, headers: { "x-bachs-signature-v2": sig } }));
const api = (path: string, body: unknown = {}) => app.request(`/api${path}`, { method: "POST", body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });

/** Starts Bachs' command-line tool and waits for the signing secret it was given for this session. */
async function listen(): Promise<string> {
  if (!key.startsWith("sk_sandbox_")) throw new Error("Put a sandbox key (sk_sandbox_...) in .env as BACHS_API_KEY.");
  const run = Bun.spawn([new URL("../node_modules/.bin/bachs", import.meta.url).pathname, "listen", "--forward-to", `${origin}/webhooks/bachs`, "--device-name", "silos"], { env: { ...process.env, BACHS_CONFIG_DIR: `${DATA}bachs` }, stdout: "pipe", stderr: "pipe" });
  process.on("exit", () => run.kill()); for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => process.exit(0));
  void run.exited.then((c) => console.error(`The webhook listener stopped (${c}). Payments are still found once a minute.`));
  const found = Promise.withResolvers<string>();
  const read = async (from: ReadableStream<Uint8Array>) => { const text = new TextDecoder(); for await (const part of from) { const t = text.decode(part); const m = /whsec_\w+/.exec(t); if (m) found.resolve(m[0]); console.log(t.replace(/whsec_\w+/g, "whsec_<hidden>").trimEnd()); } };
  void read(run.stdout); void read(run.stderr);
  return Promise.race([found.promise, Bun.sleep(30_000).then(() => { throw new Error("Bachs' webhook listener didn't start."); })]);
}

/** A week in the life of a small studio, made by calling the app, so the books are as real as the code. */
async function seed() {
  const DAY = 86_400_000;
  const at = (days: number) => { ago = days * DAY; };
  const paid = async (naira: number, who: string) => { fake.customerPays(naira * 100, who); await hooks(); };
  const send = async (to: string, name: string, naira: number, note: string, silo = "silo:ops") => ((await (await api("/sends", { key: crypto.randomUUID(), to, name, amount: String(naira), note, silo })).json()) as { id: string }).id;
  const claim = async (id: string, email: string, holder: string, number: string, username?: string) => {
    const u = new URL(inbox.find((m) => m.to === email && m.text.includes(id))!.text.match(/http:\S+/)![0]);
    let cookie = "";
    const go = async (path: string, form: Record<string, string> = {}) => {
      const r = await app.request(`${u.pathname}${path}${u.search}`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
      cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return r;
    };
    await go("/code");
    await go("/verify", { code: inbox.find((m) => m.to === email && m.subject === "Your claim code")!.text.match(/^\d{6}$/m)![0] });
    fake.holders.set(number, holder);
    await go("/bank", { bank: "058", number, sure: "1" });
    await hooks();
    if (username) await go("/username", { username });
    fake.settlePayouts(); await hooks();
  };
  fake.holders.set("0123456780", "BOLA AHMED"); // for trying a first payment by hand: any new person named Bola Ahmed, GTBank
  at(8); await paid(4_800_000, "Lagos Lofts"); await paid(3_900_000, "Obi & Sons");
  at(6); await claim(await send("ada@example.com", "Ada Obi", 120_000, "Brand strategy"), "ada@example.com", "ADAEZE ADA OBI", "0123456781", "ada");
  at(5); await paid(850_000, "Palm Studio"); await claim(await send("tunde@example.com", "Tunde Bello", 95_000, "Shop fittings"), "tunde@example.com", "TUNDE BELLO", "0123456782", "tunde");
  at(4); await claim(await send("zainab@example.com", "Zainab Musa", 85_000, "Logo design"), "zainab@example.com", "ZAINAB MUSA", "0123456789", "zainab"); await send("@ada", "Ada Obi", 180_000, "Design retainer", "silo:payroll");
  at(3); await paid(1_200_000, "Kora Foods"); await send("@tunde", "Tunde Bello", 140_000, "Office rent");
  at(2); await send("@zainab", "Zainab Musa", 210_000, "Photo shoot", "silo:profit"); await send("@ada", "Ada Obi", 60_000, "Flyers");
  at(1); await paid(450_000, "Palm Studio"); await send("@tunde", "Tunde Bello", 75_000, "Delivery van"); await send("@zainab", "Zainab Musa", 90_000, "VAT filing", "silo:tax");
  at(0); await send("chioma@example.com", "Chioma Eze", 65_000, "Web copy"); await send("@ada", "Ada Obi", 40_000, "Stickers");
  fake.settlePayouts(); await hooks();
  for (const [to, amount] of [["@ada", 650_000], ["@tunde", 600_000], ["@zainab", 500_000]] as const) await api("/payday/people", { to, amount: String(amount) });
  await api("/rules", { kind: "refill", from: "silo:profit", to: "silo:ops", floor: "300000", target: "600000" });
  await api("/cards", { name: "Ads", silo: "silo:ops", limit: "300000" });
  await api("/cards", { name: "Software", silo: "silo:ops", limit: "150000" });
}
const files: Record<string, string> = { "/": "index.html", "/app.js": "app.js", "/art.js": "art.js", "/pay.js": "pay.js", "/app.css": "app.css", "/urbanist-naira.woff2": "urbanist-naira.woff2" };
// The same policy the deployed app gets, so a violation shows up here first.
const policy = /Content-Security-Policy: (.+)/.exec(await Bun.file(new URL("../web/_headers", import.meta.url)).text())![1]!.replace("frame-ancestors 'none'", `frame-ancestors ${frame ?? "'none'"}`);
const web = (name: string) => new Response(Bun.file(new URL(`../web/${name}`, import.meta.url)), { headers: { "cache-control": "no-store", "content-security-policy": policy } });
// For a talk: the deck may show the app and the pages it opens, and scripts/drive.js lets it press the buttons.
const talk = (page: string, loose = "") => new Response(page.replace("<html", `<html data-deck="${frame}"`).replace("</body>", '<script src="/dev/drive.js"></script></body>'), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store", "content-security-policy": `${policy.replace("style-src 'self'", `style-src 'self'${loose}`)}; frame-src 'self'` } });
const framed = (r: Response) => { const h = new Headers(r.headers), c = h.get("content-security-policy"); if (c) h.set("content-security-policy", c.replace("frame-ancestors 'none'", `frame-ancestors 'self' ${frame}`)); return new Response(r.body, { status: r.status, headers: h }); };
const html = (body: string, refresh = "") => new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width">${refresh}<title>Silos dev</title><style>body{font:16px/1.5 system-ui;max-width:980px;margin:32px auto;padding:0 20px;color:#111}table{width:100%;border-collapse:collapse}td{padding:8px 6px;border-bottom:1px solid #ddd}form{display:inline}input,select,button{font:inherit;padding:8px 10px}iframe{width:100%;height:640px;border:1px solid #ddd}.n{text-align:right;font-variant-numeric:tabular-nums}</style>${body}`, { headers: { "content-type": "text/html" } });
const back = () => new Response(null, { status: 303, headers: { location: "/dev" } });

async function panel(note = "") {
  const accts = (await d.db.prepare("SELECT code, name, balance FROM accounts WHERE kind IN ('silo','held','clearing') ORDER BY kind DESC, sort /* scan-ok: ten rows */").all<{ code: string; name: string; balance: number }>()).results;
  const rows = (await d.db.prepare("SELECT s.id, s.status, s.amount, s.typed_name, s.last_error, p.email, p.username, p.holder_name FROM sends s JOIN people p ON p.id = s.person_id ORDER BY s.created_at DESC, s.id DESC LIMIT 20 /* scan-ok: 20 rows by index */").all<Record<string, any>>()).results;
  const btn = (path: string, label: string, hidden: Record<string, string> = {}) => `<form method=post action="${path}">${Object.entries(hidden).map(([k, v]) => `<input type=hidden name="${k}" value="${esc(v)}">`).join("")}<button>${label}</button></form> `;
  const ours = await expectedAtBachs(d), theirs = live ? parseNaira(await d.bachs.availableNgn()) : fake.platform;
  return html(`<h1>Silos dev</h1><p>${live ? "The real Bachs sandbox, and a local inbox." : "Everything here is pretend: a local copy of Bachs and a local inbox."}</p>${note ? `<p><b>${esc(note)}</b></p>` : ""}
<p>${btn("/dev/pay", "A customer pays ₦1,000,000")}${live ? "" : btn("/dev/settle", "The banks answer")}${btn("/dev/tick", "Run the clock")}</p>
<table>${accts.map((a) => `<tr><td>${esc(a.name)}<td class=n>${formatNaira(a.balance)}`).join("")}</table>
<p>Our books: ${formatNaira(ours)}. Bachs holds: ${formatNaira(theirs)}. ${ours === theirs ? "They agree." : "<b>THEY DIFFER.</b>"}</p>
<h2>Send</h2><form method=post action=/dev/send><input name=to placeholder="email or @username" required> <input name=name placeholder="Their name"> <input name=amount placeholder="Amount" size=8 required> <input name=note placeholder="What for" required> <select name=silo>${accts.filter((a) => a.code.startsWith("silo:")).map((a) => `<option value="${a.code}"${a.code === "silo:ops" ? " selected" : ""}>${a.name}`).join("")}</select> <button>Send</button></form>
<table>${rows.map((r) => `<tr><td>${esc(r.typed_name)}<br><small>${esc(r.username ? `@${r.username}` : r.email)}</small><td class=n>${formatNaira(r.amount)}<td>${r.status}${r.status === "review" ? `: ${esc(r.holder_name ?? "no name given")}` : ""}${r.last_error ? `<br><small>${esc(r.last_error)}</small>` : ""}<td>${r.status === "review" ? btn(`/dev/act/${r.id}/confirm`, "Yes, that's them", { holder_name: r.holder_name ?? "" }) : ""}${r.status === "failed" ? btn(`/dev/act/${r.id}/retry`, "Try again") : ""}${["waiting", "claimed", "review", "failed"].includes(r.status) ? btn(`/dev/act/${r.id}/cancel`, "Take back") : ""}`).join("")}</table>
<h2>Inbox</h2><table>${inbox.map((m, i) => `<tr><td>${esc(m.to)}<td><a href="/dev/mail/${i}">${esc(m.subject)}</a>`).join("")}</table>`);
}

Bun.serve({
  port, hostname: "127.0.0.1",
  async fetch(req) {
    if (req.headers.get("host") !== `localhost:${port}`) return new Response("Open http://localhost", { status: 421 });
    const { pathname } = new URL(req.url);
    const file = files[pathname];
    if (file) {
      const r = frame && pathname === "/" ? talk(await Bun.file(new URL("../web/index.html", import.meta.url)).text()) : web(file);
      if (pathname === "/") r.headers.set("set-cookie", (await app.request("/session", { method: "POST", headers: { origin }, body: JSON.stringify({ token }) })).headers.get("set-cookie")!); // signed in already, on this laptop only
      return r;
    }
    if (!pathname.startsWith("/dev")) return frame ? framed(await app.fetch(req)) : app.fetch(req);
    if (frame && pathname === "/dev/drive.js") return new Response(Bun.file(new URL("drive.js", import.meta.url)), { headers: { "cache-control": "no-store" } });
    if (frame && pathname === "/dev/mirror") return talk('<!doctype html><html lang="en"><meta charset="utf-8"><title>Copy</title><link rel="stylesheet" href="/app.css"><body></body></html>', " 'unsafe-inline'");
    if (req.method === "POST" && req.headers.get("origin") !== origin) return new Response("wrong origin", { status: 403 });
    const form = req.method === "POST" ? await req.formData().then((f) => Object.fromEntries(f) as Record<string, string>, () => ({}) as Record<string, string>) : {} as Record<string, string>;
    const reply = async (r: Response) => { await hooks(); return r.ok ? back() : panel(((await r.json()) as { message: string }).message); };
    if (pathname === "/dev/pay" && live) {
      const r = await api("/requests", { key: crypto.randomUUID(), name: "Kora Foods", amount: "1000000", note: "Branding" });
      return Response.json(await r.json());
    }
    if (pathname === "/dev/pay") { fake.customerPays(100_000_000, "Kora Foods"); await hooks(); return back(); }
    if (frame && pathname === "/dev/reset" && req.method === "POST") { setTimeout(() => process.exit(75), 50); return new Response("ok"); } // whoever started it starts it again, with fresh books
    if (pathname === "/dev/ping") return new Response("dev");
    if (pathname === "/dev/settle") { fake.settlePayouts(); await hooks(); return back(); }
    if (pathname === "/dev/tick") { await tick(d); return back(); }
    if (pathname === "/dev/send") return reply(await api("/sends", { ...form, key: crypto.randomUUID() }));
    const act = /^\/dev\/act\/(snd_\w+)\/(confirm|retry|cancel)$/.exec(pathname);
    if (act) return reply(await api(`/sends/${act[1]}/${act[2]}`, form));
    const mail = /^\/dev\/mail\/(\d+)$/.exec(pathname);
    if (mail) { const m = inbox[Number(mail[1])]; return m ? new Response(m.html, { headers: { "content-type": "text/html" } }) : back(); }
    return panel();
  },
});
if (live) {
  // A new set of books starts with whatever naira the sandbox already holds, so the two agree from the first day.
  const seen = await db.asD1().prepare("SELECT 1 FROM inflows LIMIT 1 /* scan-ok: one row */").first(), have = seen ? 0 : parseNaira(await d.bachs.availableNgn());
  if (have > 0) await recordPayment(d, { charge: "opening", gross: have, fee: 0, payer: "Opening balance", reference: null });
} else if (!process.env.EMPTY) await seed();
setInterval(() => void tick(d), live ? 20_000 : 60_000);
// The pretend banks answer by themselves, a few seconds after a payout is sent.
setInterval(async () => { if (fake.payouts.some((p) => p.status === "pending")) { fake.settlePayouts(); await hooks(); } }, 5_000);
console.log(`Silos: ${origin}   Controls: ${origin}/dev`);
