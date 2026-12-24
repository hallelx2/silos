/**
 * Once per deployment, after the first `bun run deploy`: `bun run setup https://silos.<you>.workers.dev`
 * Makes the app's own secrets, tells the Bachs sandbox where to send webhooks, and stores it all in the Worker.
 * Values are kept in .env and never printed. Safe to run again.
 */
import { randomBytes } from "node:crypto";
const url = (process.argv[2] ?? "").replace(/\/$/, ""), file = Bun.file(new URL("../.env", import.meta.url));
if (!/^https:\/\/[^/]+$/.test(url)) throw new Error("Give the app's address, like https://silos.you.workers.dev");
let env = await file.text();
const read = (k: string) => new RegExp(`^${k}=(.+)$`, "m").exec(env)?.[1]?.trim() ?? "";
const keep = async (k: string, v: string) => { env = new RegExp(`^${k}=.*$`, "m").test(env) ? env.replace(new RegExp(`^${k}=.*$`, "m"), () => `${k}=${v}`) : `${env.trimEnd()}\n${k}=${v}\n`; await Bun.write(file, env); };
const key = read("BACHS_API_KEY");
if (!key.startsWith("sk_sandbox_")) throw new Error("Put a sandbox key in .env as BACHS_API_KEY first.");
for (const k of ["APP_SECRET", "OWNER_TOKEN"]) if (!read(k)) await keep(k, randomBytes(32).toString("hex"));

const bachs = async (method: string, path: string, body?: object) => {
  const r = await fetch(`https://sandbox-api.bachs.io${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const j = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (!r.ok) throw new Error(`Bachs ${method} ${path}: ${r.status} ${j.detail ?? ""}`);
  return j;
};
// "all" includes the people being paid. Without it, their payout events never arrive.
const want = { name: "Silos", url: `${url}/webhooks/bachs`, event_source: "all", event_types: ["collection.succeeded", "payout_destination.approved", "payout.paid", "payout.failed"] };
const list = await bachs("GET", "/v1/webhooks/endpoints");
const mine = ((list.items ?? list.endpoints ?? list.data ?? []) as { endpoint_id: string; url: string }[]).find((e) => e.url === want.url);
if (!mine) await keep("BACHS_WEBHOOK_SECRET", (await bachs("POST", "/v1/webhooks/endpoints", want)).signing_secret);
else if (!read("BACHS_WEBHOOK_SECRET")) await keep("BACHS_WEBHOOK_SECRET", (await bachs("GET", `/v1/webhooks/endpoints/${mine.endpoint_id}`)).signing_secret);

const secrets = Object.fromEntries(["APP_SECRET", "OWNER_TOKEN", "BACHS_API_KEY", "BACHS_WEBHOOK_SECRET", "RESEND_API_KEY"].map((k) => [k, read(k)]).filter(([, v]) => v));
const put = Bun.spawn(["wrangler", "secret", "bulk"], { stdin: new Blob([JSON.stringify(secrets)]), stdout: "ignore", stderr: "inherit" });
if (await put.exited) throw new Error("Cloudflare didn't take the secrets.");
console.log(`Ready: ${url}\nWebhooks: ${mine ? "already registered" : "registered"}. Stored: ${Object.keys(secrets).join(", ")}. Sign in with OWNER_TOKEN from .env.`);
