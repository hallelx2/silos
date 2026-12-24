import { hmacHex, sameText } from "./crypto";
import { parseNaira } from "./money";
import { recordPayment } from "./requests";
import { applyPayout, syncBank } from "./sends";
import type { Deps } from "./types";

/** X-Bachs-Signature-V2: "t=<seconds>,v1=<hex>", with one v1 per valid secret while a secret is being rotated. */
export async function verifySignature(header: string | null, raw: string, secret: string, nowMs: number): Promise<boolean> {
  const parts = (header ?? "").split(",").map((p) => p.trim().split("=", 2) as [string, string | undefined]);
  const t = parts.find(([k]) => k === "t")?.[1];
  if (!t || !/^\d+$/.test(t) || Math.abs(nowMs / 1000 - Number(t)) > 300) return false;
  const expected = await hmacHex(secret, `${t}.${raw}`);
  return parts.filter(([k, v]) => k === "v1" && v && sameText(v, expected)).length > 0;
}

interface BachsEvent { id: string; type: string; account?: string; data: Record<string, unknown> }
const text = (v: unknown) => (typeof v === "string" ? v : null);

/** Claim the event, do the work, then mark it done, so a failure half way is finished by Bachs' next delivery. */
export async function handleEvent(d: Deps, e: BachsEvent): Promise<"done" | "duplicate"> {
  const now = d.now();
  const claimed = await d.db.prepare(`INSERT INTO webhook_events (id, type, status, claimed_at) VALUES (?1, ?2, 'received', ?3)
    ON CONFLICT (id) DO UPDATE SET status = 'received', attempts = attempts + 1, claimed_at = ?3
    WHERE webhook_events.status = 'failed' OR (webhook_events.status = 'received' AND webhook_events.claimed_at < ?4) RETURNING id`)
    .bind(e.id, e.type, now, now - 60_000).first();
  if (!claimed) return "duplicate";
  try {
    await apply(d, e);
    await d.db.prepare("UPDATE webhook_events SET status = 'done', error = NULL WHERE id = ? AND status = 'received'").bind(e.id).run();
    return "done";
  } catch (err) {
    await d.db.prepare("UPDATE webhook_events SET status = 'failed', error = ? WHERE id = ? AND status = 'received'").bind(String((err as Error).message).slice(0, 300), e.id).run();
    throw err;
  }
}

async function apply(d: Deps, e: BachsEvent) {
  const x = e.data;
  switch (e.type) {
    case "collection.succeeded": {
      if (e.account || x.settlement_currency !== "NGN") return; // someone else's sale, or not naira
      const fee = text(x.processing_fee), charge = text(x.charge_id);
      // The docs show settlement_amount after the fee; the sandbox sends it before (measured 2026-12-24). For a naira
      // payment, what was paid less the fee is right either way. Otherwise assume before, so we never count money we don't have.
      const gross = text(x.currency === "NGN" ? x.amount : x.settlement_amount);
      if (!charge || gross === null || fee === null) throw new Error("payment has no final settlement figures yet"); // Bachs redelivers
      const customer = (x.customer ?? {}) as { name?: string; email?: string };
      const transfer = (x.payment_method_details as { bank_transfer?: { sender_name?: string } } | undefined)?.bank_transfer;
      await recordPayment(d, { charge, gross: parseNaira(gross), fee: parseNaira(fee), payer: customer.name || transfer?.sender_name || customer.email || null, reference: x.currency === "NGN" ? text(x.reference) : null });
      return;
    }
    case "payout_destination.approved":
      if (e.account) await syncBank(d, e.account, text(x.destination_id) ?? undefined);
      return;
    case "payout.paid":
    case "payout.failed": {
      const m = /^(snd_[a-z0-9]+)-(\d+)$/.exec(text(x.reference) ?? "");
      const id = text(x.withdrawal_id);
      if (!m || !id) return; // not one of ours
      await applyPayout(d, m[1]!, Number(m[2]), { id, status: e.type === "payout.paid" ? "completed" : "failed", failure_reason: text(x.error) });
      return;
    }
  }
}
