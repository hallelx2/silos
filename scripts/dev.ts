/**
 * The whole app on this laptop, no keys and no real money: `bun run dev`, then open http://localhost:4700 (controls at /dev)
 * Uses the local Bachs and a local inbox. The owner token never leaves the machine because the panel calls the app directly.
 */
import { createApp } from "../src/app";
import { Bachs } from "../src/bachs";
import { FakeBachs } from "../src/fake-bachs";
import { TestD1 } from "../src/local-d1";
import { esc } from "../src/mail";
import { formatNaira } from "../src/money";
import { expectedAtBachs } from "../src/ledger";
import { tick } from "../src/tick";
import type { Deps, Email } from "../src/types";

const port = Number(process.env.PORT ?? 4700);
const origin = `http://localhost:${port}`;
const secret = () => crypto.randomUUID() + crypto.randomUUID();
const [token, hook] = [secret(), secret()];
const fake = new FakeBachs({ webhookSecret: hook, now: () => now(), hostedBase: `${origin}/dev/bank`, checkoutBase: `${origin}/dev/checkout` });
const inbox: (Email & { at: number })[] = [];
const db = new TestD1();
let ago = 0; // the seed below plays the past week through the real code
const now = () => Date.now() - ago;
const d: Deps = {
  db: db.asD1(), now, bachs: new Bachs({ key: "sk_sandbox_local_fake", fetch: fake.fetch }),
  mail: { send: async (m) => { inbox.unshift({ ...m, at: now() }); } },
  cfg: { appUrl: origin, secret: secret(), senderName: "Northwind Labs", ownerEmail: "founder@northwind.example", ownDomains: ["northwind.example"] },
};
const app = createApp(d, { ownerToken: token, webhookSecret: hook });
const hooks = () => fake.deliver(async (body, sig) => app.request("/webhooks/bachs", { method: "POST", body, headers: { "x-bachs-signature-v2": sig } }));
const api = (path: string, body: unknown = {}) => app.request(`/api${path}`, { method: "POST", body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });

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
    fake.addBank(fake.openLink((await go("/bank")).headers.get("location")!.split("/").at(-1)!)!.account, number, holder);
    await hooks();
    if (username) await go("/username", { username });
    fake.settlePayouts(); await hooks();
  };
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
const files: Record<string, string> = { "/": "index.html", "/app.js": "app.js", "/art.js": "art.js", "/app.css": "app.css", "/urbanist-naira.woff2": "urbanist-naira.woff2" };
// The same policy the deployed app gets, so a violation shows up here first.
const policy = /Content-Security-Policy: (.+)/.exec(await Bun.file(new URL("../web/_headers", import.meta.url)).text())![1]!;
const web = (name: string) => new Response(Bun.file(new URL(`../web/${name}`, import.meta.url)), { headers: { "cache-control": "no-store", "content-security-policy": policy } });
const html = (body: string, refresh = "") => new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width">${refresh}<title>Silos dev</title><style>body{font:16px/1.5 system-ui;max-width:980px;margin:32px auto;padding:0 20px;color:#111}table{width:100%;border-collapse:collapse}td{padding:8px 6px;border-bottom:1px solid #ddd}form{display:inline}input,select,button{font:inherit;padding:8px 10px}iframe{width:100%;height:640px;border:1px solid #ddd}.n{text-align:right;font-variant-numeric:tabular-nums}</style>${body}`, { headers: { "content-type": "text/html" } });
const back = () => new Response(null, { status: 303, headers: { location: "/dev" } });

async function panel(note = "") {
  const accts = (await d.db.prepare("SELECT code, name, balance FROM accounts WHERE kind IN ('silo','held','clearing') ORDER BY kind DESC, sort /* scan-ok: ten rows */").all<{ code: string; name: string; balance: number }>()).results;
  const rows = (await d.db.prepare("SELECT s.id, s.status, s.amount, s.typed_name, s.last_error, p.email, p.username, p.holder_name FROM sends s JOIN people p ON p.id = s.person_id ORDER BY s.created_at DESC, s.id DESC LIMIT 20 /* scan-ok: 20 rows by index */").all<Record<string, any>>()).results;
  const btn = (path: string, label: string, hidden: Record<string, string> = {}) => `<form method=post action="${path}">${Object.entries(hidden).map(([k, v]) => `<input type=hidden name="${k}" value="${esc(v)}">`).join("")}<button>${label}</button></form> `;
  const ours = await expectedAtBachs(d);
  return html(`<h1>Silos dev</h1><p>Everything here is pretend: a local copy of Bachs and a local inbox.</p>${note ? `<p><b>${esc(note)}</b></p>` : ""}
<p>${btn("/dev/pay", "A customer pays ₦1,000,000")}${btn("/dev/settle", "The banks answer")}${btn("/dev/tick", "Run the clock")}</p>
<table>${accts.map((a) => `<tr><td>${esc(a.name)}<td class=n>${formatNaira(a.balance)}`).join("")}</table>
<p>Our books: ${formatNaira(ours)}. Bachs holds: ${formatNaira(fake.platform)}. ${ours === fake.platform ? "They agree." : "<b>THEY DIFFER.</b>"}</p>
<h2>Send</h2><form method=post action=/dev/send><input name=to placeholder="email or @username" required> <input name=name placeholder="Their name"> <input name=amount placeholder="Amount" size=8 required> <input name=note placeholder="What for" required> <select name=silo>${accts.filter((a) => a.code.startsWith("silo:")).map((a) => `<option value="${a.code}"${a.code === "silo:ops" ? " selected" : ""}>${a.name}`).join("")}</select> <button>Send</button></form>
<table>${rows.map((r) => `<tr><td>${esc(r.typed_name)}<br><small>${esc(r.username ? `@${r.username}` : r.email)}</small><td class=n>${formatNaira(r.amount)}<td>${r.status}${r.status === "review" ? `: ${esc(r.holder_name)}` : ""}${r.last_error ? `<br><small>${esc(r.last_error)}</small>` : ""}<td>${r.status === "review" ? btn(`/dev/act/${r.id}/confirm`, "Yes, that's them", { holder_name: r.holder_name }) : ""}${r.status === "failed" ? btn(`/dev/act/${r.id}/retry`, "Try again") : ""}${["waiting", "claimed", "review", "failed"].includes(r.status) ? btn(`/dev/act/${r.id}/cancel`, "Take back") : ""}`).join("")}</table>
<h2>Inbox</h2><table>${inbox.map((m, i) => `<tr><td>${esc(m.to)}<td><a href="/dev/mail/${i}">${esc(m.subject)}</a>`).join("")}</table>`);
}

Bun.serve({
  port, hostname: "127.0.0.1",
  async fetch(req) {
    if (req.headers.get("host") !== `localhost:${port}`) return new Response("Open http://localhost", { status: 421 });
    const { pathname } = new URL(req.url);
    const file = files[pathname];
    if (file) {
      const r = web(file);
      if (pathname === "/") r.headers.set("set-cookie", (await app.request("/session", { method: "POST", headers: { origin }, body: JSON.stringify({ token }) })).headers.get("set-cookie")!); // signed in already, on this laptop only
      return r;
    }
    if (!pathname.startsWith("/dev")) return app.fetch(req);
    if (req.method === "POST" && req.headers.get("origin") !== origin) return new Response("wrong origin", { status: 403 });
    const form = req.method === "POST" ? await req.formData().then((f) => Object.fromEntries(f) as Record<string, string>, () => ({}) as Record<string, string>) : {} as Record<string, string>;
    const reply = async (r: Response) => { await hooks(); return r.ok ? back() : panel(((await r.json()) as { message: string }).message); };
    if (pathname === "/dev/pay") { fake.customerPays(100_000_000, "Kora Foods"); await hooks(); return back(); }
    if (pathname === "/dev/ping") return new Response("dev");
    const till = /^\/dev\/checkout\/(\w+)$/.exec(pathname);
    if (till && req.method === "GET") return html(`<h1>Pay</h1><p>Local stand-in for the page Bachs hosts.</p><form method=post><input name=name value="Kora Foods" required> <button>Pay now</button></form>`);
    if (till) { const c = fake.payCheckout(till[1]!, form.name!); await hooks(); return new Response(null, { status: 303, headers: { location: c?.back ?? "/dev" } }); }
    if (pathname === "/dev/settle") { fake.settlePayouts(); await hooks(); return back(); }
    if (pathname === "/dev/tick") { await tick(d); return back(); }
    if (pathname === "/dev/send") return reply(await api("/sends", { ...form, key: crypto.randomUUID() }));
    const act = /^\/dev\/act\/(snd_\w+)\/(confirm|retry|cancel)$/.exec(pathname);
    if (act) return reply(await api(`/sends/${act[1]}/${act[2]}`, form));
    const mail = /^\/dev\/mail\/(\d+)$/.exec(pathname);
    if (mail) { const m = inbox[Number(mail[1])]; return m ? new Response(m.html, { headers: { "content-type": "text/html" } }) : back(); }
    const bank = /^\/dev\/bank\/(\w+)$/.exec(pathname);
    if (bank && req.method === "GET") return html(`<h1>Add an account</h1><p>Local stand-in for the page Bachs hosts. Number 0001112224 is always rejected.</p><form method=post><input name=number value=0123456789 required pattern="[0-9]{10}"> <input name=holder placeholder="Account holder" value="ZAINAB MUSA" required> <button>Save</button></form>`);
    if (bank) {
      const l = fake.openLink(bank[1]!);
      if (!l) return html("<h1>This link has been used</h1><p>Go back and tap the button again.</p>");
      fake.addBank(l.account, form.number!, form.holder!);
      await hooks();
      return new Response(null, { status: 303, headers: { location: l.back } });
    }
    return panel();
  },
});
if (!process.env.EMPTY) await seed();
setInterval(() => void tick(d), 60_000);
// The pretend banks answer by themselves, a few seconds after a payout is sent.
setInterval(async () => { if (fake.payouts.some((p) => p.status === "pending")) { fake.settlePayouts(); await hooks(); } }, 5_000);
console.log(`Silos: ${origin}   Controls: ${origin}/dev`);
