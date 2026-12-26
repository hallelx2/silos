/**
 * Bachs' sandbox, in memory, for the calls this app makes. Compared with the real sandbox on 2026-12-24 for
 * checkouts, payments, accounts, banks, transfers and payouts. It keeps real balances, honours Idempotency-Key and unique references, signs its webhooks, and
 * can lose a response after doing the work, which is the failure that causes double payments.
 */
import { hmacHex } from "./crypto";
import { parseNaira, toNaira } from "./money";
import type { Destination, Payout, Transfer } from "./bachs";

type Fault = "lost" | "down"; // lost: the work happened, the answer didn't arrive. down: nothing happened.
interface P extends Payout { account: string; to: string; total: number; value: number; bad: boolean }

export class FakeBachs {
  platform = 0;
  pending = 0;
  readonly accounts = new Map<string, { id: string; email: string; name: string; balance: number; destinations: Destination[] }>();
  readonly transfers: Transfer[] = [];
  readonly payouts: P[] = [];
  readonly calls: string[] = [];
  private readonly cache = new Map<string, { print: string; status: number; body: string }>();
  private readonly faults: { match: RegExp; kind: Fault }[] = [];
  /** Whose account each number is. A number nobody registered belongs to a stranger. */
  readonly holders = new Map<string, string>();
  readonly events: { id: string; body: string }[] = [];
  readonly checkouts: { id: string; reference: string; gross: number; charge?: object }[] = [];
  private number = false;
  private n = 0;

  constructor(private readonly o: { webhookSecret: string; now: () => number; ownDomains?: string[] }) {}
  private id = (p: string) => `${p}_${(++this.n).toString().padStart(6, "0")}`;

  /** Demo containers keep the pretend Bachs next to SQLite, so a restart doesn't empty the books. */
  snapshot() {
    return {
      platform: this.platform, pending: this.pending, n: this.n, number: this.number,
      accounts: [...this.accounts.values()], transfers: this.transfers, payouts: this.payouts,
      holders: [...this.holders.entries()], events: this.events, checkouts: this.checkouts,
    };
  }
  restore(s: ReturnType<FakeBachs["snapshot"]>) {
    this.platform = s.platform; this.pending = s.pending; this.n = s.n; this.number = s.number;
    this.accounts.clear(); for (const a of s.accounts) this.accounts.set(a.id, a);
    this.transfers.splice(0, this.transfers.length, ...s.transfers);
    this.payouts.splice(0, this.payouts.length, ...s.payouts);
    this.holders.clear(); for (const [k, v] of s.holders) this.holders.set(k, v);
    this.events.splice(0, this.events.length, ...s.events);
    this.checkouts.splice(0, this.checkouts.length, ...s.checkouts);
  }

  failNext(match: RegExp, kind: Fault) { this.faults.push({ match, kind }); }

  fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const what = `${req.method} ${url.pathname}`;
    this.calls.push(what);
    const i = this.faults.findIndex((f) => f.match.test(what));
    const fault = i >= 0 ? this.faults.splice(i, 1)[0]!.kind : null;
    if (fault === "down") return Response.json({ detail: "Service unavailable" }, { status: 503 });
    const raw = req.method === "POST" ? await req.text() : "";
    const as = req.headers.get("x-account-id");
    const idem = req.headers.get("idempotency-key");
    const slot = `${as ?? ""}|${idem}`;
    const print = `${what}|${raw}`;
    const seen = idem ? this.cache.get(slot) : undefined;
    let res: Response;
    if (seen) res = seen.print === print ? new Response(seen.body, { status: seen.status }) : no(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key was already used with a different request");
    else {
      res = this.route(req.method, url, as, raw ? JSON.parse(raw) : {});
      if (idem && res.ok) {
        this.cache.set(slot, { print, status: 409, body: JSON.stringify({ error_code: "IDEMPOTENCY_IN_PROGRESS", detail: "Still running" }) });
        this.cache.set(slot, { print, status: res.status, body: await res.clone().text() });
      }
    }
    if (fault === "lost") throw new Error("connection reset");
    return res;
  };

  private route(method: string, url: URL, as: string | null, b: Record<string, any>): Response {
    const path = url.pathname;
    const acct = as ? this.accounts.get(as) : null;
    if (as && !acct) return no(403, "FORBIDDEN", "Not an account of yours");
    if (method === "GET" && path === "/v1/balances") {
      return Response.json({ balances: [{ currency: "NGN", available_balance: toNaira(acct ? acct.balance : this.platform), pending_balance: toNaira(acct ? 0 : this.pending) }] });
    }
    if (method === "POST" && path === "/v1/checkout-sessions") {
      const id = this.id("chk");
      if (this.checkouts.some((c) => c.reference === b.reference)) return no(400, "", "Reference already exists for this organization");
      this.checkouts.push({ id, reference: b.reference, gross: parseNaira(b.pricing.amount) });
      return Response.json({ checkout_id: id, checkout_url: null, client_secret: `secret-${id}`, status: "open", expires_at: new Date(this.o.now() + b.expires_in_minutes * 60_000).toISOString() });
    }
    const chk = /^\/v1\/checkout-sessions\/(\w+)$/.exec(path);
    if (method === "GET" && chk) { const c = this.checkouts.find((x) => x.id === chk[1]); return c ? Response.json({ checkout_id: c.id, status: c.charge ? "completed" : "open", charge: c.charge ?? null }) : no(404, "NOT_FOUND", "No such checkout"); }
    if (path === "/v1/virtual-accounts") {
      if (method === "GET" && !this.number) return no(404, "NOT_FOUND", "No virtual account");
      this.number = true;
      return Response.json({ id: "va_fake", currency: "NGN", account_number: "9002847361", account_name: "Your business", bank_name: "Nombank MFB (test)", bank_code: "090645", status: "active" });
    }
    if (method === "POST" && path === "/v1/accounts") {
      if (this.o.ownDomains?.some((x) => b.contact_email.endsWith(`@${x}`))) return no(400, "email_not_persons_own", "contact_email must be the person's own");
      const a = { id: this.id("acct"), email: b.contact_email, name: b.display_name, balance: 0, destinations: [] };
      this.accounts.set(a.id, a);
      return Response.json({ id: a.id }, { status: 201 });
    }
    if (method === "GET" && path === "/v1/reference/banks") return Response.json({ country: "NG", banks: [{ name: "GTBank Plc", code: "058" }, { name: "Access Bank", code: "044" }] });
    if (method === "POST" && path === "/v1/misc/bank-accounts/resolve") {
      if (["998", "999"].includes(b.bank_code)) return Response.json({ resolved: false, lookup_supported: false, account_name: null });
      const name = this.holders.get(b.account_number) ?? null;
      return Response.json({ resolved: !!name, lookup_supported: true, account_name: name });
    }
    if (method === "POST" && path === "/v1/payouts/destinations") {
      const old = acct!.destinations.find((x) => x.account_number === b.account_number);
      if (old) return Response.json(old);
      const dest: Destination = { id: this.id("pd"), type: "bank_account", currency: "NGN", status: "approved", is_usable: true, account_name: this.holders.get(b.account_number) ?? null, account_number: b.account_number };
      acct!.destinations.push(dest);
      this.emit("payout_destination.approved", { destination_id: dest.id, type: "bank_account", currency: "NGN", status: "approved" }, acct!.id);
      return Response.json(dest);
    }
    if (method === "GET" && path === "/v1/payouts/destinations") return Response.json({ destinations: acct!.destinations, total: acct!.destinations.length });
    if (method === "POST" && path === "/v1/transfers") {
      const amount = parseNaira(b.amount);
      const to = b.destination === "self" ? null : this.accounts.get(b.destination);
      if (b.destination !== "self" && !to) return no(404, "NOT_FOUND", "No such account");
      if ((acct ? acct.balance : this.platform) < amount) return no(400, "INSUFFICIENT_BALANCE", "Insufficient balance");
      if (acct) { acct.balance -= amount; this.platform += amount; } else { this.platform -= amount; to!.balance += amount; }
      const t: Transfer = { id: this.id("tr"), source: acct?.id ?? "platform", destination: to?.id ?? "platform", amount: b.amount, status: "paid", transfer_group: b.transfer_group };
      this.transfers.unshift(t);
      return Response.json(t);
    }
    if (method === "GET" && path === "/v1/transfers") {
      const who = url.searchParams.get("connected_account_id");
      const off = Number(url.searchParams.get("offset") ?? 0);
      return Response.json({ items: this.transfers.filter((t) => t.source === who || t.destination === who).slice(off, off + 100) });
    }
    if (method === "POST" && path === "/v1/payouts") {
      const value = parseNaira(b.amount);
      const dest = acct!.destinations.find((x) => x.id === b.destination);
      if (!dest) return no(400, "DESTINATION_NOT_FOUND", "No such destination");
      if (value < 10_000) return no(400, "AMOUNT_BELOW_MINIMUM", "Below the minimum");
      if (this.payouts.some((p) => p.account === as && p.reference === b.reference)) return no(400, "", "Reference already exists for this organization");
      if (acct!.balance < value) return no(400, "INSUFFICIENT_BALANCE", "Insufficient balance");
      if (this.platform < 5_000) return no(400, "PLATFORM_FEE_UNFUNDED", "Your balance can't cover the payout fee");
      acct!.balance -= value;
      this.platform -= 5_000;
      const p: P = { id: this.id("pay"), status: "pending", amount: b.amount, fee: "50.00", reference: b.reference, failure_reason: null, account: as!, to: dest.account_number!, total: value + 5_000, value, bad: dest.account_number === "0001112224" };
      this.payouts.unshift(p);
      return Response.json(p);
    }
    if (method === "GET" && path === "/v1/payouts") return Response.json({ items: this.payouts.filter((p) => p.account === as && p.reference === url.searchParams.get("reference")) });
    return no(404, "NOT_FOUND", `The fake has no ${method} ${path}`);
  }

  // ── Things that happen in the world, each returning after queueing its webhook ──
  private emit(type: string, data: object, account?: string) {
    const id = this.id("evt");
    this.events.push({ id, body: JSON.stringify({ id, type, created_at: new Date(this.o.now()).toISOString(), organization_id: account ?? "platform", ...(account ? { account } : {}), data }) });
  }
  customerPays(gross: number, name: string, held = false, chk?: FakeBachs["checkouts"][number]) {
    // Deposit to the account number: 1%, up to ₦300. Checkout by transfer: 1.5%, up to ₦2,000.
    const fee = chk ? Math.min(Math.round(gross * 0.015), 200_000) : Math.min(Math.round(gross / 100), 30_000);
    if (held) this.pending += gross - fee; else this.platform += gross - fee;
    const charge = this.id("ch");
    if (chk) chk.charge = { payment_id: charge, status: "succeeded", amount: toNaira(gross), currency: "NGN", fees: { amount: toNaira(fee), currency: "NGN" }, customer: { name } };
    this.emit("collection.succeeded", { charge_id: charge, checkout_id: chk?.id ?? null, reference: chk?.reference ?? null, status: "SUCCEEDED", amount: toNaira(gross), currency: "NGN", settlement_amount: toNaira(gross), settlement_currency: "NGN", processing_fee: toNaira(fee), processing_fee_currency: "NGN", fee_bearer: "merchant", customer: { name } });
  }
  payCheckout(id: string, name: string, gross?: number) {
    const c = this.checkouts.find((x) => x.id === id);
    if (c) this.customerPays(gross ?? c.gross, name, false, c);
    return c;
  }
  releaseHeld() { this.platform += this.pending; this.pending = 0; }
  /** An account added some other way than our page. */
  addBank(account: string, number: string, holder: string) {
    const dest: Destination = { id: this.id("pd"), type: "bank_account", currency: "NGN", status: "approved", is_usable: true, account_name: holder, account_number: number };
    this.accounts.get(account)!.destinations.push(dest);
    this.emit("payout_destination.approved", { destination_id: dest.id, type: "bank_account", currency: "NGN", status: "approved" }, account);
  }
  /** The bank answers every payout in flight. */
  settlePayouts() {
    for (const p of this.payouts.filter((x) => x.status === "pending")) {
      p.status = p.bad ? "failed" : "completed";
      if (p.bad) { p.failure_reason = "The account number isn't valid for this bank."; this.accounts.get(p.account)!.balance += p.value; this.platform += 5_000; }
      this.emit(p.bad ? "payout.failed" : "payout.paid", { withdrawal_id: p.id, reference: p.reference, status: p.status, amount: toNaira(p.total), ...(p.bad ? { error: p.failure_reason } : {}) }, p.account);
    }
  }
  async sign(body: string) {
    const t = Math.floor(this.o.now() / 1000);
    return `t=${t},v1=${await hmacHex(this.o.webhookSecret, `${t}.${body}`)}`;
  }
  /** Deliver queued webhooks through the app's real endpoint. */
  async deliver(post: (body: string, signature: string) => Promise<Response>): Promise<number[]> {
    const out: number[] = [];
    for (const e of this.events.splice(0)) out.push((await post(e.body, await this.sign(e.body))).status);
    return out;
  }
}
const no = (status: number, error_code: string, detail: string) => Response.json({ detail, error_code }, { status });
