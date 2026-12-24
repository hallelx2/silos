/**
 * The Bachs calls this app makes, straight over REST (the npm SDK has no Connect as of 2026-12-23).
 * Two kinds of failure, because they need opposite handling:
 *   BachsRefused  Bachs answered no. Nothing happened. Safe to tell the user and stop.
 *   BachsUnknown  Timeout, 5xx, 429 or "in progress". It may have happened. Look it up before doing anything else.
 */
export class BachsRefused extends Error {
  constructor(readonly status: number, readonly code: string, detail: string) { super(detail); }
}
export class BachsUnknown extends Error {}

export interface Destination { id: string; type: string; currency: string; status: string; is_usable?: boolean; account_name?: string | null; account_number?: string | null; created_at?: string | null }
export interface Transfer { id: string; source: string; destination: string; amount: string; status: string; transfer_group?: string | null }
export interface Payout { id: string; status: "pending" | "processing" | "completed" | "failed"; amount: string; fee?: string | null; reference?: string | null; failure_reason?: string | null }

export interface AccountNumber { account_number: string; account_name: string; bank_name: string; status: string }

export interface BachsOptions { key: string; baseUrl?: string; fetch?: (req: Request) => Promise<Response>; timeoutMs?: number }

export class Bachs {
  private readonly base: string;
  constructor(private readonly o: BachsOptions) {
    if (!o.key.startsWith("sk_sandbox_")) throw new Error("BACHS_API_KEY must be a sandbox key (sk_sandbox_). Live keys are refused.");
    this.base = o.baseUrl ?? "https://sandbox-api.bachs.io";
  }

  private async call<T>(method: "GET" | "POST", path: string, opts: { body?: unknown; as?: string; idem?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.o.key}`, accept: "application/json" };
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (opts.as) headers["x-account-id"] = opts.as;
    if (opts.idem) headers["idempotency-key"] = opts.idem;
    let res: Response;
    let text: string;
    try {
      res = await (this.o.fetch ?? fetch)(new Request(this.base + path, {
        method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000),
      }));
      text = await res.text();
    } catch (e) {
      throw new BachsUnknown(`${method} ${path}: ${(e as Error).message}`);
    }
    let json: { detail?: unknown; error_code?: string } = {};
    try { json = text ? JSON.parse(text) : {}; } catch { throw new BachsUnknown(`${method} ${path}: ${res.status}, unreadable body`); }
    if (res.ok) return json as T;
    const detail = typeof json.detail === "string" ? json.detail : `Bachs answered ${res.status}`;
    const code = json.error_code ?? "";
    if (res.status >= 500 || res.status === 429 || res.status === 408 || code.startsWith("IDEMPOTENCY_") || /already exists/i.test(detail) || code === "account_write_in_progress") {
      throw new BachsUnknown(`${method} ${path}: ${res.status} ${detail}`);
    }
    throw new BachsRefused(res.status, code, detail);
  }

  async availableNgn(): Promise<string> {
    const r = await this.call<{ balances: { currency: string; available_balance: string }[] }>("GET", "/v1/balances");
    return r.balances.find((b) => b.currency === "NGN")?.available_balance ?? "0.00";
  }

  /** A hosted page for one exact amount. Naira only, because only naira can be split into the silos. */
  checkout(c: { reference: string; amount: string; back: string; minutes: number }) {
    return this.call<{ checkout_id: string; checkout_url: string; expires_at: string }>("POST", "/v1/checkout-sessions", {
      idem: `silos-${c.reference}`,
      body: { pricing: { currency: "NGN", amount: c.amount }, reference: c.reference, payment_method_types: ["NGN_BANK_TRANSFER", "NGN_CARD"], expires_in_minutes: c.minutes, success_url: `${c.back}?done=1`, cancel_url: c.back },
    });
  }

  /** The business's own permanent naira number. Null until it has been created. */
  async accountNumber(): Promise<AccountNumber | null> {
    try { return await this.call<AccountNumber>("GET", "/v1/virtual-accounts?currency=NGN"); } catch (e) { if (e instanceof BachsRefused && e.status === 404) return null; throw e; }
  }
  /** Asking again returns the same number. */
  createAccountNumber() { return this.call<AccountNumber>("POST", "/v1/virtual-accounts", { body: { currency: "NGN" } }); }

  createPerson(p: { id: string; email: string; name: string }) {
    const parts = p.name.trim().split(/\s+/);
    return this.call<{ id: string }>("POST", "/v1/accounts", {
      idem: `silos-${p.id}`,
      body: {
        contact_email: p.email, display_name: p.name, first_name: parts[0], last_name: parts.slice(1).join(" ") || parts[0],
        country: "NG", entity_type: "individual", dashboard: "none",
        capabilities: { payouts: { requested: true } },
        responsibilities: { losses: { collector: "platform" }, fees: { collector: "platform" } }, // we pay the ₦50
      },
    });
  }

  /** Opens once and dies in five minutes, so make it on the tap and redirect. Never email it. */
  bankLink(account: string, returnUrl: string) {
    return this.call<{ url: string }>("POST", `/v1/accounts/${encodeURIComponent(account)}/account-links`, {
      body: { type: "payout_destination", return_url: returnUrl, refresh_url: returnUrl },
    });
  }

  async destinations(account: string): Promise<Destination[]> {
    return (await this.call<{ destinations: Destination[] }>("GET", "/v1/payouts/destinations?limit=100", { as: account })).destinations;
  }

  transfer(t: { from?: string; to: string; amount: string; group: string; description: string }) {
    return this.call<Transfer>("POST", "/v1/transfers", {
      as: t.from, idem: `silos-${t.group}`,
      body: { destination: t.to, amount: t.amount, currency: "NGN", description: t.description, transfer_group: t.group },
    });
  }

  /** The list cannot filter on transfer_group, so read this account's transfers and match it here. */
  async findTransfer(account: string, group: string): Promise<Transfer | null> {
    for (let offset = 0; offset < 1000; offset += 100) {
      const r = await this.call<{ items: Transfer[] }>("GET", `/v1/transfers?connected_account_id=${encodeURIComponent(account)}&kind=manual&limit=100&offset=${offset}`);
      const hit = r.items.find((t) => t.transfer_group === group);
      if (hit) return hit;
      if (r.items.length < 100) return null;
    }
    throw new BachsUnknown("too many transfers to search");
  }

  payout(p: { account: string; destination: string; amount: string; reference: string; narration: string }) {
    return this.call<Payout>("POST", "/v1/payouts", {
      as: p.account, idem: `silos-${p.reference}`,
      body: { destination: p.destination, amount: p.amount, reference: p.reference, narration: p.narration },
    });
  }

  async findPayout(account: string, reference: string): Promise<Payout | null> {
    const r = await this.call<{ items: Payout[] }>("GET", `/v1/payouts?reference=${encodeURIComponent(reference)}`, { as: account });
    return r.items.find((p) => p.reference === reference) ?? null;
  }
}
