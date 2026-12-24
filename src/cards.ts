import { newId } from "./crypto";
import { silos } from "./ledger";
import { UserError, type Deps } from "./types";

/** Preview only: Bachs has no card service, so a card here has a name, a silo and a limit, and no number. */
export interface CardRow { id: string; name: string; silo: string; monthly_limit: number; frozen: number; created_at: number }
export const listCards = async (d: Deps) => (await d.db.prepare("SELECT * FROM cards ORDER BY id LIMIT 30 /* scan-ok: at most 30 cards */").all<CardRow>()).results;

export async function createCard(d: Deps, i: { name: string; silo: string; limit: number }): Promise<CardRow> {
  const name = i.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > 24) throw new UserError("BAD_NAME", "Give the card a name of up to 24 characters.");
  if (!(await silos(d)).some((s) => s.code === i.silo)) throw new UserError("BAD_SILO", "Choose a silo for the card.");
  if (i.limit <= 0) throw new UserError("BAD_AMOUNT", "Enter a limit above zero.");
  if ((await listCards(d)).length >= 30) throw new UserError("TOO_MANY", "You can have up to 30 cards.", 409);
  const id = newId("crd", d.now());
  await d.db.prepare("INSERT INTO cards (id, name, silo, monthly_limit, created_at) VALUES (?,?,?,?,?)").bind(id, name, i.silo, i.limit, d.now()).run();
  return (await d.db.prepare("SELECT * FROM cards WHERE id = ?").bind(id).first<CardRow>())!;
}
export async function changeCard(d: Deps, id: string, i: { frozen?: boolean; limit?: number }): Promise<CardRow> {
  if (i.limit !== undefined && i.limit <= 0) throw new UserError("BAD_AMOUNT", "Enter a limit above zero.");
  await d.db.prepare("UPDATE cards SET frozen = COALESCE(?, frozen), monthly_limit = COALESCE(?, monthly_limit) WHERE id = ?").bind(i.frozen === undefined ? null : i.frozen ? 1 : 0, i.limit ?? null, id).run();
  const c = await d.db.prepare("SELECT * FROM cards WHERE id = ?").bind(id).first<CardRow>();
  if (!c) throw new UserError("NOT_FOUND", "We couldn't find that card.", 404);
  return c;
}
export const removeCard = async (d: Deps, id: string) => { await d.db.prepare("DELETE FROM cards WHERE id = ?").bind(id).run(); };
