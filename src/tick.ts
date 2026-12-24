import { splitArrived } from "./ledger";
import { deliverMail } from "./mail";
import { checkRequests } from "./requests";
import { runRules } from "./rules";
import { sweep } from "./sends";
import type { Deps } from "./types";

/** Each step stands alone, so one failing service cannot stop the others. */
export async function tick(d: Deps) {
  const out: Record<string, unknown> = {};
  for (const [name, step] of [["requests", checkRequests], ["split", splitArrived], ["rules", runRules], ["sends", sweep], ["mail", deliverMail]] as const) {
    try { out[name] = await step(d); } catch (e) { out[name] = { error: (e as Error).message }; console.error("tick", name, (e as Error).message); }
  }
  return out;
}
