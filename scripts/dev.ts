/**
 * The whole app on this laptop, no keys and no real money: `bun run dev`, then open http://localhost:4700/dev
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
const fake = new FakeBachs({ webhookSecret: hook, now: Date.now, hostedBase: `${origin}/dev/bank` });
const inbox: (Email & { at: number })[] = [];
const db = new TestD1();
const d: Deps = {
  db: db.asD1(), now: Date.now, bachs: new Bachs({ key: "sk_sandbox_local_fake", fetch: fake.fetch }),
  mail: { send: async (m) => { inbox.unshift({ ...m, at: Date.now() }); } },
  cfg: { appUrl: origin, secret: secret(), senderName: "Northwind Labs", ownerEmail: "founder@northwind.example", ownDomains: ["northwind.example"] },
};
const app = createApp(d, { ownerToken: token, webhookSecret: hook });
const hooks = () => fake.deliver(async (body, sig) => app.request("/webhooks/bachs", { method: "POST", body, headers: { "x-bachs-signature-v2": sig } }));
const api = (path: string, body: unknown = {}) => app.request(`/api${path}`, { method: "POST", body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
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
    const { pathname } = new URL(req.url);
    if (!pathname.startsWith("/dev")) return app.fetch(req);
    if (req.method === "POST" && req.headers.get("origin") !== origin) return new Response("wrong origin", { status: 403 });
    const form = req.method === "POST" ? Object.fromEntries(await req.formData()) as Record<string, string> : {};
    const reply = async (r: Response) => { await hooks(); return r.ok ? back() : panel(((await r.json()) as { message: string }).message); };
    if (pathname === "/dev/pay") { fake.customerPays(100_000_000, "Kora Foods"); await hooks(); return back(); }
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
setInterval(() => void tick(d), 60_000);
console.log(`Silos dev: ${origin}/dev`);
