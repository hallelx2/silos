import { createApp } from "./app";
import { Bachs } from "./bachs";
import { ResendMailer } from "./mail";
import { tick } from "./tick";
import type { Deps } from "./types";

export interface Env {
  DB: D1Database; APP_URL: string; APP_SECRET: string; OWNER_TOKEN: string; OWNER_EMAIL: string; OWN_DOMAINS: string; SENDER_NAME: string;
  BACHS_API_KEY: string; BACHS_WEBHOOK_SECRET: string; RESEND_API_KEY: string; MAIL_FROM: string;
}

const deps = (e: Env): Deps => ({
  db: e.DB, now: Date.now, bachs: new Bachs({ key: e.BACHS_API_KEY }), mail: new ResendMailer(e.RESEND_API_KEY, e.MAIL_FROM),
  cfg: { appUrl: e.APP_URL.replace(/\/$/, ""), secret: e.APP_SECRET, senderName: e.SENDER_NAME, ownerEmail: e.OWNER_EMAIL, ownDomains: (e.OWN_DOMAINS ?? "").split(",").map((x) => x.trim()).filter(Boolean) },
});

export default {
  fetch: (req, env, ctx) => createApp(deps(env), { ownerToken: env.OWNER_TOKEN, webhookSecret: env.BACHS_WEBHOOK_SECRET }).fetch(req, env, ctx),
  scheduled: async (_e, env) => { await tick(deps(env)); },
} satisfies ExportedHandler<Env>;
