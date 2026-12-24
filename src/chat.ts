/**
 * Reads what the owner typed and proposes one action. It never writes: the app shows the proposal as a card, and the
 * owner's tap calls the same endpoints a form would. Plain rules, no model, so the same words always give the same card.
 */
import { formatNaira } from "./money";
import { PAYOUT_FEE, MIN_SEND } from "./sends";

export interface ChatPerson { name: string; email: string; username: string | null; ready: boolean }
export interface ChatContext {
  silos: { code: string; name: string; balance: number }[];
  split: { silo: string; bps: number }[];
  people: ChatPerson[];
  open: { id: string; name: string; email: string; username: string | null; amount: number; status: string }[]; // can still be taken back
}
interface Who { to: string; name: string; ready: boolean }
type Need = "who" | "name" | "amount" | "note" | "each" | "from" | "to" | "payer";
export interface Draft { kind: "pay" | "move" | "request"; need: Need; who: Who[]; amounts: number[]; notes: string[]; silo: string; from: string; to: string }
export interface PayRow extends Who { amount: number; note: string }
export type Card =
  | { type: "pay"; silo: string; rows: PayRow[]; fee: number; total: number; short: number }
  | { type: "move"; from: string; to: string; amount: number; short: number }
  | { type: "split"; shares: { silo: string; bps: number }[]; was: { silo: string; bps: number }[] }
  | { type: "take"; sends: ChatContext["open"] }
  | { type: "card"; name: string; silo: string; limit: number }
  | { type: "silos"; focus: string | null }
  | { type: "week"; side: "in" | "out" }
  | { type: "people" }
  | { type: "sends" }
  | { type: "request"; name: string; amount: number; note: string }
  | { type: "refill"; from: string; to: string; floor: number; target: number }
  | { type: "monthly"; from: string; to: string; amount: number; day: number }
  | { type: "payroll"; to: string; name: string; amount: number }
  | { type: "silo"; name: string }
  | { type: "payday" } | { type: "account" } | { type: "rules" } | { type: "requests" };
export interface Reply { say: string; card?: Card; draft?: Draft; chips?: string[] }

const START = ["Send money", "What's in Tax?", "Move money", "Get paid"];
const VERB = /^\s*(?:please\s+|abeg\s+)?(?:send|pay|give|transfer|move|shift|top up|take|cancel|split|make|create|how|what|who|show|request|invoice|when|every|add)\b/i;
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The owner's own silo names, longest first so "Tax reserve" wins over "Tax". */
function vocab(c: ChatContext) {
  const SILO: Record<string, string> = Object.fromEntries(c.silos.map((s) => [s.name.toLowerCase(), s.code]));
  for (const [word, code] of [["taxes", "silo:tax"], ["operations", "silo:ops"]] as const) if (!SILO[word] && c.silos.some((s) => s.code === code)) SILO[word] = code;
  return { SILO, SILO_RE: `(${Object.keys(SILO).sort((a, b) => b.length - a.length).map(quote).join("|")})` };
}
const title = (s: string) => s.replace(/(^|[\s'-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
const list = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** "₦85,000", "85k", "1.5m" as exact kobo; null when it isn't a whole number of kobo. */
export function amountOf(digits: string, unit = ""): number | null {
  const [int, frac = ""] = digits.replace(/,/g, "").split(".");
  if (int!.length > 11 || frac.length > 8) return null;
  const scale = (/^(k|thousand|grand)$/i.test(unit) ? 1_000 : /^(m|million)$/i.test(unit) ? 1_000_000 : 1) * 100;
  const part = (Number(frac || 0) * scale) / 10 ** frac.length;
  const n = Number(int) * scale + part;
  return Number.isSafeInteger(n) && Number.isInteger(part) && n > 0 && n <= 1e13 ? n : null;
}

/** Largest remainder over whole units, so the parts always add up to the total. */
export function spread(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const w = sum ? weights : weights.map(() => 1);
  const all = sum || w.length;
  const out = w.map((x) => Math.floor((total * x) / all));
  const order = w.map((x, i) => ({ i, rem: (total * x) % all })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (let left = total - out.reduce((a, b) => a + b, 0), k = 0; left > 0; left--, k++) out[order[k % order.length]!.i]!++;
  return out;
}

interface Parsed { text: string; who: Who[]; amounts: number[]; notes: string[]; unknown: string | null; twins: ChatPerson[]; missing: string | null; marks: Who[] }

/** Swaps people and amounts for marks, so a note can be cut out without swallowing either. */
function parse(raw: string, c: ChatContext): Parsed {
  const { SILO, SILO_RE } = vocab(c);
  let text = ` ${raw.replace(/\s+/g, " ").trim()} `;
  const who: Who[] = [], found: { at: number; w: Who }[] = [];
  let twins: ChatPerson[] = [], missing: string | null = null;
  const mark = (p: Who) => { found.push({ at: 0, w: p }); return `⟦W${found.length - 1}⟧`; };
  const known = (p: ChatPerson): Who => ({ to: p.username ? `@${p.username}` : p.email, name: p.name, ready: p.ready });
  text = text.replace(/[^\s@<>",;()]+@[^\s@<>",;()]+\.[^\s@<>",;().]+(?:\.[^\s@<>",;().]+)*/g, (e) => {
    const p = c.people.find((x) => x.email === e.toLowerCase());
    return mark(p ? known(p) : { to: e.toLowerCase(), name: "", ready: false });
  });
  text = text.replace(/@([a-z][a-z0-9_]{2,19})\b/gi, (all, u: string) => {
    const p = c.people.find((x) => x.username === u.toLowerCase());
    if (p) return mark(known(p));
    missing ??= u.toLowerCase();
    return all;
  });
  // Names only where a person would be named, so a payment "for Grace Hall rent" stays a note.
  for (const by of ["full", "first"] as const) {
    const seen = new Map<string, ChatPerson[]>();
    for (const p of c.people) {
      const k = (by === "full" ? p.name : p.name.split(" ")[0]!).toLowerCase();
      if (k && !SILO[k]) seen.set(k, [...(seen.get(k) ?? []), p]);
    }
    for (const [k, ps] of [...seen].sort((a, b) => b[0].length - a[0].length)) {
      const re = new RegExp(`((?:^|\\b(?:pay|send|give|to|and|back|from|cancel)|,|⟧)\\s*)${quote(k)}(?:'s)?(?=[\\s,.!?]|$)`, "gi");
      text = text.replace(re, (_, pre: string) => { if (ps.length > 1) { twins = ps; return `${pre}⟦T⟧`; } return pre + mark(known(ps[0]!)); });
    }
  }
  const NUM = "(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d+)?";
  const strong: number[] = [];
  text = text.replace(new RegExp(`(?<![\\w.,⟦-])(₦\\s*|ngn\\s*|n(?=\\d))?${NUM}\\s*(k|m|thousand|million|grand)?(?![\\w%/]|\\.\\d|,\\d|\\s*(?:%|percent))`, "gi"), (all, cur, int, frac, unit) => {
    if (!cur && !unit && !int.includes(",")) return all;
    const n = amountOf(int + (frac ?? ""), unit);
    if (!n) return all;
    strong.push(n);
    return `⟦A⟧`;
  });
  const amounts = strong;
  if (!strong.length) { // bare numbers: only before the note, so "50000 for invoice 4471" is one amount
    const cut = text.search(/\sfor\s/i);
    const weak = (s: string) => s.replace(/(?<![\w.,⟦⟧/-])(\d{3,}(?:\.\d+)?)(?![\w%/]|\.\d|\s*(?:%|percent))/g, (all, d) => { const n = amountOf(d); if (!n) return all; amounts.push(n); return "⟦A⟧"; });
    text = cut < 0 ? weak(text) : weak(text.slice(0, cut)) + text.slice(cut);
    if (!amounts.length) text = weak(text);
  }
  const notes = [...text.matchAll(new RegExp(`\\bfor\\s+((?!⟦).+?)(?=\\s*(?:,|\\band\\b)?\\s*(?:(?:pay|send|give)\\s+)?⟦|\\s+(?:to|from|and|,)\\s+(?:⟦|(?:my |the )?${SILO_RE}\\b)|\\s*$)`, "gi"))]
    .map((m) => m[1]!.replace(/^(?:the|a|an|her|his|their)\s+/i, "").replace(/[\s.,!]+$/, "")).filter(Boolean).map((n) => n[0]!.toUpperCase() + n.slice(1));
  for (const m of text.matchAll(/⟦W(\d+)⟧/g)) who.push(found[Number(m[1])]!.w); // in the order they were typed
  const stray = /\b(?:pay|send|give|to)\s+(?!(?:to|for|from|me|my|the|a|some|money|cash|it|them|someone|somebody|back|out|people|everyone|and|each|all|half|everything)\b)([\p{L}][\p{L}'-]+)/iu.exec(text)?.[1] ?? null;
  return { text, marks: found.map((f) => f.w), who, amounts, notes, twins, missing, unknown: !who.length && stray && !SILO[stray.toLowerCase()] ? title(stray) : null };
}

export function reply(raw: string, draft: Draft | null, c: ChatContext): Reply {
  const { SILO, SILO_RE } = vocab(c);
  const said = raw.trim().slice(0, 500);
  const p = parse(said, c);
  const low = p.text.toLowerCase();
  const has = (re: RegExp) => re.test(low);
  const siloAfter = (words: string) => SILO[new RegExp(`\\b(?:${words})\\s+(?:my\\s+|the\\s+)?${SILO_RE}\\b`).exec(low)?.[1] ?? ""] ?? "";
  const named = SILO[new RegExp(`\\b${SILO_RE}\\b`).exec(low)?.[1] ?? ""] ?? null;

  if (!said) return { say: "What do you want to do?", chips: START };
  if (draft) {
    if (draft.need !== "note" && has(/^\s*(?:never ?mind|stop|forget it|cancel|no)\s*[.!]*\s*$/)) return { say: "Okay, nothing was sent.", chips: START };
    const fresh = VERB.test(said) && (p.amounts.length > 0 || p.who.length > 0 || (draft.need !== "note" && named !== null && !["from", "to"].includes(draft.need)));
    if (!fresh) return fill(draft, said, p, named, c);
  }

  if (has(/\b(?:take|get|pull|claw)\b.*\bback\b|^\s*(?:cancel|undo|recall|stop)\b/)) return takeBack(p, c);
  if (has(/\bcards?\b/) && has(/\b(?:make|create|new|add|open|give|get|want|need)\b/) && !p.who.length) {
    const label = /(?:a|an|new|my|the|⟦A⟧)\s+(?:new\s+)?([a-z]+)\s+card\b/.exec(low.replace(/⟦a⟧/g, "⟦A⟧"))?.[1];
    const fits = label && !SILO[label] && !["new", "virtual", "a"].includes(label) ? title(label) : p.notes[0] ?? "Spending";
    return { say: "Cards are a preview: Bachs has no card service yet, so this one can't pay for anything.", card: { type: "card", name: fits.slice(0, 24), silo: named ?? "silo:ops", limit: p.amounts[0] ?? 10_000_000 } };
  }
  const from = siloAfter("from|out of"), into = siloAfter("to|into|in|top up|topup|inside|refill|when|if|whenever|fill");
  if (has(/\bsilo\b/) && has(/\b(?:make|create|new|add|open|want|need)\b/) && !p.amounts.length) {
    const name = /\bsilo\s+(?:called|named|for)\s+(?:my\s+|the\s+)?(.+?)\s*[.!]*$/i.exec(said)?.[1] ?? /\b(?:a|an|new|my)\s+(?:new\s+)?(?!new\b)([\p{L}][\p{L}\p{N} &'-]*?)\s+silo\b/iu.exec(said)?.[1];
    return name ? { say: "It starts empty. Give it a share of the split when you're ready.", card: { type: "silo", name: title(name).slice(0, 20) } } : { say: "What should it be called? For example: “add a silo called Marketing”." };
  }
  if (has(/\b(?:every|each) month\b|\bmonthly\b/) && p.amounts.length === 1) {
    if (p.who.length === 1 && p.who[0]!.name) return { say: "I'll add them to payday. You still approve each one.", card: { type: "payroll", to: p.who[0]!.to, name: p.who[0]!.name, amount: p.amounts[0]! } };
    const day = Number(/\b(?:on|by)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/.exec(low)?.[1] ?? 1);
    if (from && into && from !== into) return day >= 1 && day <= 28 ? { say: "It runs by itself each month.", card: { type: "monthly", from, to: into, amount: p.amounts[0]!, day } } : { say: "Choose a day from 1 to 28, so it exists in every month." };
    if (!p.who.length) return { say: "Tell me both silos, like “every month on the 5th move 100k from Profit to Tax”." };
  }
  if (has(/\b(?:falls?|drops?|goes|gets|is|runs?|go|get)\s+(?:to\s+)?(?:below|under|low)|\brefill\b|\bbelow\b/) && named && !p.who.length) {
    const to = SILO[new RegExp(`\\b(?:when|if|whenever|refill|fill|keep)\\s+(?:my\\s+|the\\s+)?${SILO_RE}\\b`).exec(low)?.[1] ?? ""] || (named !== from ? named : "");
    if (to && from && to !== from && p.amounts.length === 2) return { say: "It runs by itself, inside your own silos.", card: { type: "refill", from, to, floor: Math.min(...p.amounts), target: Math.max(...p.amounts) } };
    return { say: "Say it like “when Ops falls below 300k, fill it to 600k from Profit”." };
  }
  if (!p.amounts.length && !p.who.length && has(/\bpay ?day\b|\bsalaries\b|\brun (?:the |my )?payroll\b|\bpay (?:everyone|everybody|(?:the|my) team|staff)\b/)) return { say: "Check everyone, then approve once.", card: { type: "payday" } };
  if (has(/\baccount (?:number|details)\b|\bget paid\b|\bmy account\b/)) return { say: "Customers can transfer to this, or you can send them a link.", card: { type: "account" }, chips: ["Request a payment"] };
  if (has(/\bowes?\b|\bmy (?:requests|invoices)\b|\bunpaid\b/)) return { say: "Here's what you've asked for.", card: { type: "requests" } };
  if (has(/^\s*(?:please\s+|abeg\s+)?(?:request|invoice|bill|charge|ask)\b|\bpayment link\b|\brequest a payment\b/)) {
    const plain = p.text.replace(/⟦W(\d+)⟧/g, (_, i: string) => p.marks[Number(i)]!.name || p.marks[Number(i)]!.to);
    const name = /\b(?:from|invoice|bill|charge|ask)\s+(?!(?:⟦|a payment|for\b|from\b))(.+?)(?=\s*⟦|\s+for\b|\s*$)/i.exec(plain)?.[1]?.replace(/[\s.,!]+$/, "") ?? "";
    return ask({ kind: "request", need: "payer", who: name ? [{ to: "", name: name.slice(0, 80), ready: false }] : [], amounts: p.amounts.slice(0, 2), notes: p.notes.slice(0, 1), silo: "", from: "", to: "" }, c);
  }
  if (has(/\brules?\b|\bautomat/)) return { say: "Your rules run by themselves.", card: { type: "rules" } };
  const isMove = has(/\b(?:move|shift|top up|topup|put|transfer|send|add|take)\b/);
  const splitting = has(/%|\bpercent\b|\bmy split\b|\d+\s*\/\s*\d+/) || has(/\b(?:change|set|edit|show)\b.*\bsplit\b/);
  if (splitting && !p.who.length) return splitCard(said, c);
  if (isMove && !p.who.length && !p.unknown && !p.missing && !p.twins.length && (named || has(/\bmove\b|\bshift\b/))) {
    const base = c.silos.find((s) => s.code === from)?.balance ?? 0;
    const amounts = p.amounts.length ? p.amounts : from && has(/\b(?:everything|all|the rest)\b/) && base ? [base] : from && has(/\bhalf\b/) && base > 1 ? [Math.floor(base / 2)] : [];
    return ask({ kind: "move", need: "amount", who: [], amounts: amounts.slice(0, 1), notes: [], silo: "", from, to: into }, c);
  }
  if (p.who.length || p.unknown || p.twins.length || p.missing || (has(/\b(?:send|pay|give)\b/) && !has(/\b(?:did|have|how much|who|what)\b/))) {
    if (has(/\b(?:did|have|what|how much|when|has)\b/) && !p.amounts.length) return { say: "Here are your latest payments.", card: { type: "sends" } };
    const note = p.notes;
    const silo = siloAfter("from|out of|using") || (note.some((n) => /salar|wage|pay ?roll|pay ?day/i.test(n)) || has(/\bsalar|\bwage/) ? "silo:payroll" : "silo:ops");
    const d: Draft = { kind: "pay", need: "who", who: p.who, amounts: p.amounts, notes: note, silo, from: "", to: "" };
    const split = has(/\bsplit\b|\bshare\b/) && p.amounts.length === 1 && p.who.length > 1;
    if (split) d.amounts = spread(p.amounts[0]!, p.who.map(() => 1));
    else if (has(/\beach\b|\bapiece\b/) && p.amounts.length === 1) d.amounts = p.who.map(() => p.amounts[0]!);
    if (p.twins.length) return { say: `Which ${p.twins[0]!.name.split(" ")[0]}?`, draft: { ...d, need: "who" }, chips: p.twins.map((x) => x.username ? `@${x.username}` : x.email) };
    if (p.missing) return { say: `Nobody has the username @${p.missing}. Check it, or give me their email.`, draft: { ...d, need: "who" } };
    if (p.unknown && !p.who.length) return { say: `I don't know ${p.unknown} yet. What's their email?`, draft: { ...d, need: "who" } };
    return ask(d, c);
  }
  if (has(/\bpeople\b|\bcontacts?\b|\bteam\b|\bwho can i\b/)) return { say: c.people.length ? "These are the people you've paid." : "You haven't paid anyone yet.", card: c.people.length ? { type: "people" } : undefined, chips: c.people.length ? undefined : ["Send money"] };
  if (has(/\bwaiting\b|\bpending\b|\bunclaimed\b|\bpayments?\b|\breceipts?\b|\bwho (?:did|have)\b/)) return { say: c.open.length ? `${c.open.length} ${c.open.length === 1 ? "payment is" : "payments are"} still open.` : "Every payment has gone through.", card: { type: "sends" } };
  if (has(/\bcame in\b|\bcome in\b|\b(?:made|make)\b|\bearn|\breceive|\bincome\b|\bmoney in\b/)) return { say: "Money in, last 7 days.", card: { type: "week", side: "in" } };
  if (has(/\bspen[dt]\b|\bweek\b|\bpaid\b|\bwent out\b|\bexpenses?\b|\bmoney out\b/)) return { say: "Money out, last 7 days.", card: { type: "week", side: "out" } };
  if (named || has(/\bhow much\b|\bbalance\b|\btotal\b|\bmoney\b|\bsilos?\b|\bi have\b/)) {
    const s = c.silos.find((x) => x.code === named);
    return s ? { say: `${s.name} has ${formatNaira(s.balance)}.`, card: { type: "silos", focus: s.code } }
      : { say: `You have ${formatNaira(c.silos.reduce((n, x) => n + x.balance, 0))} in all.`, card: { type: "silos", focus: null } };
  }
  if (has(/\bthank|\bthanks\b|\bnice\b|\bcool\b/)) return { say: "Anytime." };
  if (has(/^\s*(?:hi|hey|hello|yo|help|how far)\b|\bcan you do\b/)) return { say: "Tell me what to do with your money, in your own words.", chips: START };
  return { say: "I didn't get that. Try one of these.", chips: START };
}

function fill(d: Draft, said: string, p: Parsed, named: string | null, c: ChatContext): Reply {
  const next: Draft = { ...d };
  const again = (say: string): Reply => ({ say, draft: d });
  if (d.need === "payer") {
    next.who = [{ to: "", name: said.replace(/^from\s+/i, "").slice(0, 80), ready: false }];
  } else if (d.need === "note") next.notes = [(p.notes.length === 1 && /^\s*for\b/i.test(said) ? p.notes[0]! : said).slice(0, 140)];
  else if (d.need === "name") {
    if (/[@\d]/.test(said) || said.length > 80) return again("I need their full name, as it is on their account.");
    let used = false;
    next.who = d.who.map((w) => !w.name && !used ? (used = true, { ...w, name: title(said) }) : w);
  } else if (d.need === "amount") {
    if (!p.amounts.length) return again("How much? For example 50k.");
    next.amounts = p.amounts;
  } else if (d.need === "who") {
    if (!p.who.length) {
      const one = c.people.filter((x) => x.name.toLowerCase().split(" ").includes(said.toLowerCase()) || x.name.toLowerCase() === said.toLowerCase());
      if (one.length !== 1) return again("I need their email or @username.");
      next.who = [{ to: one[0]!.username ? `@${one[0]!.username}` : one[0]!.email, name: one[0]!.name, ready: one[0]!.ready }];
    } else next.who = p.who;
    if (p.amounts.length) next.amounts = p.amounts;
    if (p.notes.length) next.notes = p.notes;
  } else if (d.need === "each") {
    if (/each/i.test(said)) next.amounts = d.who.map(() => d.amounts[0]!);
    else if (/split|share|between/i.test(said)) next.amounts = spread(d.amounts[0]!, d.who.map(() => 1));
    else return again("Each, or split between them?");
  } else {
    if (!named) return { ...again("Which silo?"), chips: c.silos.map((s) => s.name) };
    next[d.need] = named;
  }
  return ask(next, c);
}

/** Ask for the first thing still missing, or show the card. */
function ask(d: Draft, c: ChatContext): Reply {
  const need = (n: Need, say: string, chips?: string[]): Reply => ({ say, draft: { ...d, need: n }, chips });
  if (d.kind === "move") {
    const names = (not: string) => c.silos.filter((s) => s.code !== not).map((s) => s.name);
    if (!d.from) return need("from", "From which silo?", names(d.to));
    if (!d.to || d.to === d.from) return need("to", "To which silo?", names(d.from));
    if (!d.amounts.length) return need("amount", "How much?");
    const amount = d.amounts[0]!;
    return { say: "Moving between silos is free.", card: { type: "move", from: d.from, to: d.to, amount, short: Math.max(0, amount - c.silos.find((s) => s.code === d.from)!.balance) } };
  }
  if (d.kind === "request") {
    if (!d.who.length) return need("payer", "Who should pay you?");
    if (d.amounts.length !== 1) return need("amount", `How much should ${d.who[0]!.name} pay?`);
    if (d.amounts[0]! < MIN_SEND) return need("amount", `The smallest payment is ${formatNaira(MIN_SEND)}. How much?`);
    if (!d.notes.length) return need("note", "What's it for?");
    return { say: "You'll get a link to send them.", card: { type: "request", name: d.who[0]!.name, amount: d.amounts[0]!, note: d.notes[0]!.slice(0, 140) } };
  }
  if (!d.who.length) return need("who", "Who to? An email or @username.", c.people.filter((p) => p.username).slice(0, 4).map((p) => `@${p.username}`));
  if (d.who.length > 20) return { say: "That's too many at once. Send up to 20 at a time." };
  const nameless = d.who.find((w) => !w.name);
  if (nameless) return need("name", `What's the full name of ${nameless.to}?`);
  if (!d.amounts.length) return need("amount", d.who.length > 1 ? "How much for each of them?" : `How much for ${d.who[0]!.name.split(" ")[0]}?`);
  if (d.amounts.length !== d.who.length) {
    if (d.amounts.length === 1) return need("each", `${formatNaira(d.amounts[0]!)} each, or split between them?`, ["Each", "Split it"]);
    return { ...need("amount", `I see ${d.amounts.length} amounts for ${d.who.length === 1 ? "one person" : `${d.who.length} people`}. How much should I send?`) };
  }
  if (d.amounts.some((a) => a < MIN_SEND)) return need("amount", `The smallest payment is ${formatNaira(MIN_SEND)}. How much?`);
  if (!d.notes.length || (d.notes.length > 1 && d.notes.length !== d.who.length)) return need("note", "What's it for?");
  const rows = d.who.map((w, i): PayRow => ({ ...w, amount: d.amounts[i]!, note: (d.notes[i] ?? d.notes[0]!).slice(0, 140) }));
  const fee = rows.length * PAYOUT_FEE;
  const total = rows.reduce((n, r) => n + r.amount, fee);
  const s = c.silos.find((x) => x.code === d.silo)!;
  const fresh = rows.filter((r) => !r.ready).map((r) => r.name.split(" ")[0]!);
  return { say: fresh.length ? `${list(fresh)} will get an email to claim it.` : "Check it, then approve.", card: { type: "pay", silo: d.silo, rows, fee, total, short: Math.max(0, total - s.balance) } };
}

function takeBack(p: Parsed, c: ChatContext): Reply {
  if (!c.open.length) return { say: "There's nothing to take back. A payment that has been sent can't be cancelled." };
  const hit = p.who.length ? c.open.filter((s) => p.who.some((w) => w.to === s.email || w.to === `@${s.username}`)) : c.open;
  if (!hit.length) return { say: `${p.who[0]!.name || p.who[0]!.to} has nothing waiting. A payment that has been sent can't be cancelled.` };
  return { say: hit.length === 1 ? "You can still take this back." : "Which one?", card: { type: "take", sends: hit } };
}

function splitCard(said: string, c: ChatContext): Reply {
  const { SILO, SILO_RE } = vocab(c);
  const bps = (s: string) => Math.round(Number(s) * 100);
  const want = new Map<string, number>();
  const low = said.toLowerCase();
  const list4 = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/.exec(low);
  if (list4) c.silos.filter((s) => s.code !== "silo:main").forEach((s, i) => want.set(s.code, i < 4 ? bps(list4[i + 1]!) : 0));
  else {
    const before = [...low.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:%|percent)\\s*(?:of it\\s+)?(?:to|for|in|into|goes to|on)?\\s*(?:my\\s+|the\\s+)?${SILO_RE}\\b`, "g"))].map((m) => [m[2]!, m[1]!] as const);
    const after = [...low.matchAll(new RegExp(`\\b${SILO_RE}\\s*(?:to|at|is|gets|=|:)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:%|percent)`, "g"))].map((m) => [m[1]!, m[2]!] as const);
    for (const [s, n] of before.length >= after.length ? before : after) want.set(SILO[s]!, bps(n));
  }
  const was = c.silos.map((s) => ({ silo: s.code, bps: c.split.find((x) => x.silo === s.code)?.bps ?? 0 }));
  const sum = [...want.values()].reduce((a, b) => a + b, 0);
  if (!want.size) return { say: "Drag the lines, or tell me something like “20% to Tax”.", card: { type: "split", shares: was, was } };
  if (sum > 10_000) return { say: `That adds up to ${sum / 100}%. It has to be 100%.`, card: { type: "split", shares: was, was } };
  const rest = was.filter((x) => !want.has(x.silo));
  if (sum < 10_000 && !rest.length) return { say: `That adds up to ${sum / 100}%. It has to be 100%.`, card: { type: "split", shares: was, was } };
  const unit = [...want.values()].every((x) => x % 100 === 0) ? 100 : 1;
  const others = spread((10_000 - sum) / unit, rest.map((x) => x.bps)).map((x) => x * unit);
  const shares = was.map((x) => ({ silo: x.silo, bps: want.get(x.silo) ?? others[rest.indexOf(x)]! }));
  return { say: sum < 10_000 ? "I shared the rest between the others." : "This applies from the next payment.", card: { type: "split", shares, was } };
}

/** The draft comes back from the browser, so take only what we recognise. */
export function readDraft(v: unknown, codes: string[]): Draft | null {
  const d = v as Partial<Draft> | null;
  if (!d || typeof d !== "object" || !["pay", "move", "request"].includes(d.kind as string) || !["who", "name", "amount", "note", "each", "from", "to", "payer"].includes(d.need as string)) return null;
  const text = (x: unknown) => (typeof x === "string" ? x.slice(0, 254) : "");
  const silo = (x: unknown, or: string) => (codes.includes(x as string) ? (x as string) : or);
  const arr = <T>(x: unknown, f: (y: any) => T): T[] => (Array.isArray(x) ? x.slice(0, 21).map(f) : []);
  return {
    kind: d.kind as Draft["kind"], need: d.need as Need, silo: silo(d.silo, "silo:ops"), from: silo(d.from, ""), to: silo(d.to, ""),
    who: arr(d.who, (w) => ({ to: text(w?.to), name: text(w?.name), ready: w?.ready === true })).filter((w) => w.to || w.name),
    amounts: arr(d.amounts, Number).filter((n) => Number.isSafeInteger(n) && n > 0), notes: arr(d.notes, text).filter(Boolean),
  };
}
