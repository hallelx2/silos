import type { Bachs } from "./bachs";
import type { SendStatus } from "./machine";

export interface Email { to: string; subject: string; html: string; text: string; key: string }
export interface Mailer { send(m: Email): Promise<void> }

export interface Config {
  appUrl: string;
  secret: string; //       derives claim links, codes and sessions
  senderName: string; //   "Northwind Labs"
  ownerEmail: string;
  ownDomains: string[]; // Bachs refuses people whose email is on the business's own domain
}

export interface Deps { db: D1Database; bachs: Bachs; mail: Mailer; cfg: Config; now: () => number }

export interface Send {
  id: string; client_key: string; person_id: string; silo: string; amount: number; fee: number; typed_name: string; note: string;
  status: SendStatus; attempt: number; dest_id: string | null; dest_holder: string | null; dest_last4: string | null; transfer_id: string | null; transfer_started_at: number | null; payout_id: string | null;
  payout_started_at: number | null; return_started_at: number | null; last_error: string | null; tries: number; next_at: number; locked_until: number;
  expires_at: number; created_at: number; updated_at: number;
}
export interface Person {
  id: string; email: string; name: string; username: string | null; bachs_account_id: string | null; destination_id: string | null; holder_name: string | null;
  account_last4: string | null; confirmed_holder: string | null; created_at: number;
}

/** A refusal the person using the app should read. */
export class UserError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 401 | 404 | 409 | 429 = 400) { super(message); }
}
