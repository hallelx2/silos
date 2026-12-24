import { DurableObject } from "cloudflare:workers";
import { createApp } from "./app";
import { Bachs } from "./bachs";
import { ResendMailer, TestInbox } from "./mail";
import { tick } from "./tick";
import type { Deps } from "./types";

export interface Env {
  DB: D1Database; CLOCK: DurableObjectNamespace<Clock>; APP_URL: string; APP_SECRET: string; OWNER_TOKEN: string; OWNER_EMAIL: string; OWN_DOMAINS: string; SENDER_NAME: string;
  BACHS_API_KEY: string; BACHS_WEBHOOK_SECRET: string; RESEND_API_KEY?: string; MAIL_FROM?: string;
}

let bachs: Bachs | undefined; // kept between requests, so the bank list is fetched once
const deps = (e: Env): Deps => ({
  db: e.DB, now: Date.now, bachs: (bachs ??= new Bachs({ key: e.BACHS_API_KEY })),
  mail: e.RESEND_API_KEY && e.MAIL_FROM ? new ResendMailer(e.RESEND_API_KEY, e.MAIL_FROM) : new TestInbox(e.DB, Date.now),
  cfg: { appUrl: e.APP_URL.replace(/\/$/, ""), secret: e.APP_SECRET, senderName: e.SENDER_NAME, ownerEmail: e.OWNER_EMAIL, ownDomains: (e.OWN_DOMAINS ?? "").split(",").map((x) => x.trim()).filter(Boolean) },
});

/** Wakes every minute to expire, retry and look up anything a webhook missed. The next alarm is set before the work, so a crash can't stop it. */
export class Clock extends DurableObject<Env> {
  async start() { if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1_000); }
  override async alarm() { await this.ctx.storage.setAlarm(Date.now() + 60_000); await tick(deps(this.env)); }
}

let started = false;
export default {
  fetch: (req, env, ctx) => {
    if (!started) { started = true; ctx.waitUntil(env.CLOCK.getByName("clock").start().catch((e) => { started = false; console.error("clock", e.message); })); }
    return createApp(deps(env), { ownerToken: env.OWNER_TOKEN, webhookSecret: env.BACHS_WEBHOOK_SECRET }).fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
