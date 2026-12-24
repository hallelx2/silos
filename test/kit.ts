import { createApp } from "../src/app";
import { Bachs } from "../src/bachs";
import { FakeBachs } from "../src/fake-bachs";
import { expectedAtBachs } from "../src/ledger";
import { TestD1 } from "../src/local-d1";
import { tick } from "../src/tick";
import type { Deps, Email } from "../src/types";

export const OWNER = "owner-token-for-tests-0123456789";
const HOOK = "whsec_test_0123456789";

export function kit() {
  let t = Date.parse("2026-12-23T09:00:00Z");
  const now = () => t;
  const fake = new FakeBachs({ webhookSecret: HOOK, now, ownDomains: ["partner-of-ours.example"] });
  const inbox: Email[] = [];
  const mail = { down: false, send: async (m: Email) => { if (mail.down) throw new Error("mail is down"); if (!inbox.some((x) => x.key === m.key)) inbox.push(m); } };
  const d1 = new TestD1();
  const d: Deps = {
    db: d1.asD1(), now, mail, bachs: new Bachs({ key: "sk_sandbox_fake", fetch: fake.fetch }),
    cfg: { appUrl: "https://silos.test", secret: "0123456789abcdef0123456789abcdef", senderName: "Northwind Labs", ownerEmail: "founder@northwind.example", ownDomains: ["northwind.example"] },
  };
  const app = createApp(d, { ownerToken: OWNER, webhookSecret: HOOK });
  const post = async (body: string, signature: string) => app.request("/webhooks/bachs", { method: "POST", body, headers: { "x-bachs-signature-v2": signature } });
  const k = {
    d, d1, fake, app, inbox, mail, now, post,
    wait: (ms: number) => { t += ms; },
    hooks: () => fake.deliver(post),
    tick: () => tick(d),
    async api(method: string, path: string, body?: unknown) {
      const r = await app.request(`/api${path}`, { method, headers: { authorization: `Bearer ${OWNER}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: (await r.json()) as any };
    },
    async balances() {
      const r = (await d.db.prepare("SELECT code, balance FROM accounts /* scan-ok: test */").all<{ code: string; balance: number }>()).results;
      return Object.fromEntries(r.map((x) => [x.code, x.balance])) as Record<string, number>;
    },
    /** Every naira Bachs holds for us is in a silo or set aside, and the whole ledger sums to zero. */
    async reconcile() {
      const all = Object.values(await k.balances()).reduce((a, b) => a + b, 0);
      return { ledger: await expectedAtBachs(d), bachs: fake.platform, zero: all, people: [...fake.accounts.values()].reduce((n, a) => n + a.balance, 0) };
    },
    async fund(naira = 1_000_000) { fake.customerPays(naira * 100, "Kora Foods"); await k.hooks(); },
    async send(over: Record<string, unknown> = {}) {
      return k.api("POST", "/sends", { key: crypto.randomUUID(), to: "zainab@example.com", name: "Zainab Musa", silo: "silo:ops", amount: "85000", note: "Logo design", ...over });
    },
    status: async (id: string) => (await k.api("GET", `/sends/${id}`)).body.status as string,
    mailTo: (to: string, subject: RegExp) => inbox.filter((m) => m.to === to && subject.test(m.subject)),
    /** Walk the claim the way a phone does: open the emailed link, get a code, type it. */
    async claimant(id: string) {
      const link = inbox.flatMap((m) => m.text.match(/https:\/\/silos\.test\/claim\/\S+/g) ?? []).find((l) => l.includes(id))!;
      const u = new URL(link);
      let cookie = "";
      const go = async (method: string, path: string, form?: Record<string, string>) => {
        const r = await app.request(`${u.pathname}${path}${u.search}`, { method, headers: { cookie, ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) }, body: form ? new URLSearchParams(form).toString() : undefined });
        cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
        return r;
      };
      const code = () => inbox.filter((m) => m.subject === "Your claim code").at(-1)!.text.match(/^\d{6}$/m)![0];
      const who = {
        go, code,
        async signIn() { await go("POST", "/code"); return go("POST", "/verify", { code: code() }); },
        /** Type the account, see whose it is, say yes. */
        async addBank(number: string, holder: string) {
          fake.holders.set(number, holder);
          const seen = await (await go("POST", "/bank", { bank: "058", number })).text();
          if (!seen.includes(holder)) throw new Error("the page didn't show whose account it is");
          await go("POST", "/bank", { bank: "058", number, sure: "1" });
          await k.hooks();
        },
      };
      return who;
    },
  };
  return k;
}
