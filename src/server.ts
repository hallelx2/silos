/**
 * Standalone Bun server for Docker / Brimble. Same app as the Worker, with SQLite on disk and a tick loop
 * instead of D1 and the Durable Object clock.
 *
 *   BACHS_API_KEY unset  → demo: pretend Bachs, sample week, visitor is signed in
 *   BACHS_API_KEY set    → sandbox: real Bachs (sk_sandbox_ only), owner signs in with OWNER_TOKEN
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createApp } from "./app";
import { Bachs } from "./bachs";
import { seedWeek } from "./demo-seed";
import { FakeBachs } from "./fake-bachs";
import { TestD1 } from "./local-d1";
import { ResendMailer, TestInbox } from "./mail";
import { parseNaira } from "./money";
import { recordPayment } from "./requests";
import { tick } from "./tick";
import type { Deps, Email } from "./types";

export type Mode = "demo" | "sandbox";

export interface ServerConfig {
  mode: Mode;
  port: number;
  hostname: string;
  databasePath: string;
  dataDir: string;
  appUrl: string | null; // null: take it from each request (demo on a host that assigns the URL)
  appSecret: string;
  ownerToken: string;
  webhookSecret: string;
  senderName: string;
  ownerEmail: string;
  ownDomains: string[];
  bachsKey: string;
  resendKey: string;
  mailFrom: string;
  seed: boolean;
}

const secret = () => crypto.randomUUID() + crypto.randomUUID();
const trim = (s: string) => s.replace(/\/$/, "");

export function readConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const key = (env.BACHS_API_KEY ?? "").trim();
  const mode: Mode = key ? "sandbox" : "demo";
  const port = Number(env.PORT ?? 4700);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be a number from 0 to 65535.");
  const databasePath = env.DATABASE_PATH ?? "/data/silos.sqlite";
  const dataDir = env.DATA_DIR ?? dirname(databasePath);
  const ownDomains = (env.OWN_DOMAINS ?? (mode === "demo" ? "northwind.example" : "")).split(",").map((x) => x.trim()).filter(Boolean);
  const cfg: ServerConfig = {
    mode, port, hostname: env.HOST ?? "0.0.0.0", databasePath, dataDir,
    appUrl: env.APP_URL ? trim(env.APP_URL) : env.BRIMBLE_PUBLIC_URL ? trim(env.BRIMBLE_PUBLIC_URL) : null,
    appSecret: env.APP_SECRET ?? "", ownerToken: env.OWNER_TOKEN ?? "", webhookSecret: env.BACHS_WEBHOOK_SECRET ?? "",
    senderName: env.SENDER_NAME ?? env.NAME ?? (mode === "demo" ? "Northwind Labs" : "Silos"),
    ownerEmail: env.OWNER_EMAIL ?? "founder@northwind.example",
    ownDomains, bachsKey: key, resendKey: env.RESEND_API_KEY ?? "", mailFrom: env.MAIL_FROM ?? "",
    seed: env.EMPTY !== "1",
  };
  if (mode === "sandbox") {
    if (!key.startsWith("sk_sandbox_")) throw new Error("BACHS_API_KEY must be a sandbox key (sk_sandbox_). Live keys are refused.");
    if (cfg.ownerToken.length < 24) throw new Error("OWNER_TOKEN is missing or too short.");
    if (cfg.appSecret.length < 32) throw new Error("APP_SECRET is missing or too short.");
    if (cfg.webhookSecret.length < 16) throw new Error("BACHS_WEBHOOK_SECRET is missing or too short.");
    if (!cfg.appUrl) throw new Error("APP_URL is required in sandbox mode (the public https address of this deployment).");
  }
  return cfg;
}

function publicUrl(req: Request, cfg: ServerConfig): string {
  if (cfg.appUrl) return cfg.appUrl;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? `localhost:${cfg.port}`;
  const proto = (req.headers.get("x-forwarded-proto") ?? "http").split(",")[0]!.trim();
  return `${proto}://${host}`;
}

async function loadOrCreateSecrets(cfg: ServerConfig): Promise<void> {
  if (cfg.mode !== "demo") return;
  const file = Bun.file(join(cfg.dataDir, "demo-secrets.json"));
  const saved = (await file.exists()) ? await file.json() as { appSecret?: string; ownerToken?: string; webhookSecret?: string } : {};
  cfg.appSecret = cfg.appSecret.length >= 32 ? cfg.appSecret : (saved.appSecret && saved.appSecret.length >= 32 ? saved.appSecret : secret());
  cfg.ownerToken = cfg.ownerToken.length >= 24 ? cfg.ownerToken : (saved.ownerToken && saved.ownerToken.length >= 24 ? saved.ownerToken : secret());
  cfg.webhookSecret = cfg.webhookSecret.length >= 16 ? cfg.webhookSecret : (saved.webhookSecret && saved.webhookSecret.length >= 16 ? saved.webhookSecret : secret());
  await Bun.write(file, JSON.stringify({ appSecret: cfg.appSecret, ownerToken: cfg.ownerToken, webhookSecret: cfg.webhookSecret }));
}

const TYPES: Record<string, string> = {
  "index.html": "text/html;charset=utf-8", "app.js": "text/javascript;charset=utf-8", "art.js": "text/javascript;charset=utf-8",
  "pay.js": "text/javascript;charset=utf-8", "app.css": "text/css;charset=utf-8", "urbanist-naira.woff2": "font/woff2",
};
const FILES: Record<string, string> = { "/": "index.html", "/app.js": "app.js", "/art.js": "art.js", "/pay.js": "pay.js", "/app.css": "app.css", "/urbanist-naira.woff2": "urbanist-naira.woff2" };

async function staticHeaders(): Promise<Headers> {
  const raw = await Bun.file(new URL("../web/_headers", import.meta.url)).text();
  const h = new Headers({ "cache-control": "no-store" });
  for (const line of raw.split("\n")) {
    const m = /^\s+([A-Za-z0-9-]+):\s*(.+)$/.exec(line);
    if (m) h.set(m[1]!, m[2]!);
  }
  return h;
}

export async function startServer(opts: { env?: Record<string, string | undefined>; config?: ServerConfig } = {}) {
  const cfg = opts.config ?? readConfig(opts.env ?? process.env);
  mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  await loadOrCreateSecrets(cfg);

  const db = new TestD1({ file: cfg.databasePath });
  db.guard = false; // production traffic, not the test scan checker
  db.sqlite.exec("PRAGMA journal_mode = WAL;");

  let ago = 0;
  const now = () => Date.now() - ago;
  const fake = cfg.mode === "demo" ? new FakeBachs({ webhookSecret: cfg.webhookSecret, now, ownDomains: cfg.ownDomains }) : null;
  const fakeFile = join(cfg.dataDir, "fake-bachs.json");
  if (fake && (await Bun.file(fakeFile).exists())) fake.restore(await Bun.file(fakeFile).json());

  const inbox: (Email & { at: number })[] = [];
  const mail = cfg.resendKey && cfg.mailFrom
    ? new ResendMailer(cfg.resendKey, cfg.mailFrom)
    : { send: async (m: Email) => { await new TestInbox(db.asD1(), now).send(m); inbox.unshift({ ...m, at: now() }); } };

  const d: Deps = {
    db: db.asD1(), now,
    bachs: fake ? new Bachs({ key: "sk_sandbox_local_fake", fetch: fake.fetch }) : new Bachs({ key: cfg.bachsKey }),
    mail,
    cfg: {
      appUrl: cfg.appUrl ?? `http://localhost:${cfg.port || 4700}`,
      secret: cfg.appSecret, senderName: cfg.senderName, ownerEmail: cfg.ownerEmail, ownDomains: cfg.ownDomains,
    },
  };

  const app = createApp(d, { ownerToken: cfg.ownerToken, webhookSecret: cfg.webhookSecret });
  const hooks = async () => {
    if (!fake) return;
    await fake.deliver(async (body, sig) => app.request("/webhooks/bachs", { method: "POST", body, headers: { "x-bachs-signature-v2": sig } }));
    await Bun.write(fakeFile, JSON.stringify(fake.snapshot()));
  };
  const api = (path: string, body: unknown = {}) => app.request(`/api${path}`, { method: "POST", body: JSON.stringify(body), headers: { authorization: `Bearer ${cfg.ownerToken}`, "content-type": "application/json" } });

  const headers = await staticHeaders();
  const webRoot = new URL("../web/", import.meta.url);
  let ready = false;

  const serveStatic = async (name: string, req: Request) => {
    const r = new Response(Bun.file(new URL(name, webRoot)), { headers: new Headers(headers) });
    r.headers.set("content-type", TYPES[name] ?? "application/octet-stream");
    if (cfg.mode === "demo" && name === "index.html") {
      d.cfg.appUrl = publicUrl(req, cfg);
      const origin = d.cfg.appUrl;
      const session = await app.request("/session", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ token: cfg.ownerToken }) });
      const cookie = session.headers.get("set-cookie");
      if (cookie) r.headers.set("set-cookie", cookie);
    }
    return r;
  };

  const server = Bun.serve({
    port: cfg.port,
    hostname: cfg.hostname,
    async fetch(req) {
      d.cfg.appUrl = publicUrl(req, cfg);
      const { pathname } = new URL(req.url);
      if (pathname === "/health") return Response.json({ ok: ready, mode: cfg.mode }, { status: ready ? 200 : 503 });
      const file = FILES[pathname];
      if (file) return serveStatic(file, req);
      const res = await app.fetch(req);
      if (fake) await hooks();
      return res;
    },
  });

  const seen = await d.db.prepare("SELECT 1 FROM inflows LIMIT 1 /* scan-ok: one row */").first();
  if (cfg.mode === "sandbox" && !seen) {
    const have = parseNaira(await d.bachs.availableNgn());
    if (have > 0) await recordPayment(d, { charge: "opening", gross: have, fee: 0, payer: "Opening balance", reference: null });
  } else if (cfg.mode === "demo" && !seen && cfg.seed) {
    const previous = d.cfg.appUrl;
    d.cfg.appUrl = cfg.appUrl ?? `http://127.0.0.1:${server.port}`;
    await seedWeek({ fake: fake!, hooks, api, app, inbox, setAgo: (ms) => { ago = ms; } });
    ago = 0;
    d.cfg.appUrl = previous;
    await Bun.write(fakeFile, JSON.stringify(fake!.snapshot()));
  }
  ready = true;

  const clock = setInterval(() => void tick(d).then(() => fake && hooks()), 60_000);
  const banks = fake ? setInterval(async () => { if (fake.payouts.some((p) => p.status === "pending")) { fake.settlePayouts(); await hooks(); } }, 5_000) : null;

  const stop = () => {
    clearInterval(clock);
    if (banks) clearInterval(banks);
    server.stop(true);
    db.sqlite.close();
  };

  return { cfg, server, port: server.port, stop, db, fake, deps: d };
}

if (import.meta.main) {
  const started = await startServer();
  const where = started.cfg.appUrl ?? `http://${started.cfg.hostname}:${started.port}`;
  console.log(`Silos ${started.cfg.mode}: ${where}  health /health  data ${started.cfg.databasePath}`);
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { started.stop(); process.exit(0); });
}
