import { isDuplicate } from "./ledger";
import { UserError, type Deps, type Person } from "./types";

/** Names that would let someone pose as us, Bachs or a bank. */
const RESERVED = /^(admin|support|help|security|official|bachs|silos|payroll|tax|bank|cbn|gtbank|opay|kuda|moniepoint|palmpay|zenith|access|uba)/;
export const cleanUsername = (s: string) => s.trim().replace(/^@/, "").toLowerCase();

/** Only the person who proved the email can choose it. It is permanent, so a payment never reaches a later owner. */
export async function chooseUsername(d: Deps, p: Person, wanted: string): Promise<string> {
  const name = cleanUsername(wanted);
  if (p.username) return p.username;
  if (!/^[a-z][a-z0-9_]{2,19}$/.test(name)) throw new UserError("BAD_USERNAME", "Use 3 to 20 letters, numbers or underscores, starting with a letter.");
  if (RESERVED.test(name)) throw new UserError("USERNAME_TAKEN", "That username isn't available.");
  try {
    const r = await d.db.prepare("UPDATE people SET username = ? WHERE id = ? AND username IS NULL").bind(name, p.id).run();
    if (r.meta.changes) return name;
  } catch (e) {
    if (isDuplicate(e)) throw new UserError("USERNAME_TAKEN", "That username isn't available.");
    throw e;
  }
  return (await d.db.prepare("SELECT username FROM people WHERE id = ?").bind(p.id).first<{ username: string }>())!.username;
}

/** Exact match only: no search, so nobody can list who is here. */
export async function findUsername(d: Deps, typed: string): Promise<Person> {
  const p = await d.db.prepare("SELECT * FROM people WHERE username = ?").bind(cleanUsername(typed)).first<Person>();
  if (!p) throw new UserError("NO_SUCH_USER", "Nobody has that username. Check it, or send to their email.", 404);
  return p;
}
