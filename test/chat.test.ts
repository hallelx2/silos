import { expect, test } from "bun:test";
import { amountOf, reply, spread, type ChatContext, type Draft, type Reply } from "../src/chat";
import { kit } from "./kit";

const c: ChatContext = {
  silos: [["main", 120_000], ["tax", 1_840_000], ["payroll", 3_600_000], ["ops", 412_000], ["profit", 2_150_000]].map(([n, b]) => ({ code: `silo:${n}`, name: (n as string)[0]!.toUpperCase() + (n as string).slice(1), balance: (b as number) * 100 })),
  split: [{ silo: "silo:tax", bps: 1000 }, { silo: "silo:payroll", bps: 4000 }, { silo: "silo:ops", bps: 3000 }, { silo: "silo:profit", bps: 2000 }],
  people: [
    { name: "Zainab Musa", email: "zainab@example.com", username: "zainab", ready: true }, { name: "Ada Obi", email: "ada@example.com", username: "ada", ready: true },
    { name: "Tunde Bello", email: "tunde@example.com", username: null, ready: true }, { name: "Musa Ibrahim", email: "musa1@example.com", username: "musa", ready: true },
    { name: "Musa Sani", email: "musa2@example.com", username: null, ready: false }, { name: "Grace Eze", email: "grace@example.com", username: null, ready: true },
  ],
  open: [{ id: "snd_1", name: "Tunde Bello", email: "tunde@example.com", username: null, amount: 500_000, status: "waiting" }],
};
const say = (t: string, d?: Draft) => reply(t, d ?? null, c);
/** "to amount note" for each row, then the silo. */
const pay = (r: Reply) => r.card?.type === "pay" ? [...r.card.rows.map((x) => `${x.to} ${x.amount / 100} ${x.note}`), r.card.silo] : r;

test("amounts are exact", () => {
  expect([amountOf("85", "k"), amountOf("1.5", "m"), amountOf("85,000"), amountOf("0.01"), amountOf("0.001"), amountOf("1.234567891", "k"), amountOf("999999999999")]).toEqual([8_500_000, 150_000_000, 8_500_000, 1, null, null, null]);
});

test.each([
  ["send @zainab 85k for logo design", ["@zainab 85000 Logo design", "silo:ops"]],
  ["Pay zainab ₦85,000 for the logo from profit", ["@zainab 85000 Logo", "silo:profit"]],
  ["send 85k from ops to zainab@example.com for logo", ["@zainab 85000 Logo", "silo:ops"]],
  ["send 50k for flyers to @ada", ["@ada 50000 Flyers", "silo:ops"]],
  ["pay @ada 50000 for invoice 4471", ["@ada 50000 Invoice 4471", "silo:ops"]],
  ["pay @ada n50k for 2 logos", ["@ada 50000 2 logos", "silo:ops"]],
  ["pay @ada 650k and tunde 600k for december 2026 salary", ["@ada 650000 December 2026 salary", "tunde@example.com 600000 December 2026 salary", "silo:payroll"]],
  ["send 50k to @ada and 60k to @zainab for photos", ["@ada 50000 Photos", "@zainab 60000 Photos", "silo:ops"]],
  ["pay @ada 50k for logo and @zainab 60k for flyers", ["@ada 50000 Logo", "@zainab 60000 Flyers", "silo:ops"]],
  ["split 100k between @ada, @zainab and tunde for the shoot", ["@ada 33333.34 Shoot", "@zainab 33333.33 Shoot", "tunde@example.com 33333.33 Shoot", "silo:ops"]],
  ["pay @ada and @zainab 20k each for lunch", ["@ada 20000 Lunch", "@zainab 20000 Lunch", "silo:ops"]],
  ["send @ada 1.5m for Grace Hall rent", ["@ada 1500000 Grace Hall rent", "silo:ops"]],
  ["send @ada 50k for tax filing", ["@ada 50000 Tax filing", "silo:ops"]],
] as [string, string[]][])("%s", (text, want) => expect(pay(say(text))).toEqual(want));

test("it asks for what is missing, one thing at a time", () => {
  let r = say("send money to kemi@example.com");
  expect(r.say).toContain("full name");
  r = say("kemi ade", r.draft); expect(r.say).toBe("How much for Kemi?");
  r = say("40k", r.draft); expect(r.say).toBe("What's it for?");
  r = say("pay for the December shoot", r.draft);
  expect(pay(r)).toEqual(["kemi@example.com 40000 pay for the December shoot", "silo:ops"]);
  expect(r.say).toBe("Kemi will get an email to claim it.");
});

test("it asks instead of guessing", () => {
  expect(say("pay musa 50k for rice").chips).toEqual(["@musa", "musa2@example.com"]);
  expect(pay(say("@musa", say("pay musa 50k for rice").draft))).toEqual(["@musa 50000 Rice", "silo:ops"]);
  expect(say("pay @nobody 50k for rice").say).toContain("@nobody");
  expect(say("pay bola 50k for rice").say).toContain("Bola");
  expect(say("pay @ada and @zainab 50k for rice").chips).toEqual(["Each", "Split it"]);
  expect(say("pay @ada 50k 60k for rice").say).toContain("2 amounts");
  expect(say("pay @ada 50,60 for rice").card).toBeUndefined();
  expect(say("send @ada -50k for rice").card).toBeUndefined();
  expect(say("pay @ada 50k").say).toBe("What's it for?");
  expect(say("never mind", say("pay @ada 50k").draft).draft).toBeUndefined();
});

test("moves, short money, split, taking back and questions", () => {
  expect(say("move 200k from profit to ops").card).toEqual({ type: "move", from: "silo:profit", to: "silo:ops", amount: 20_000_000, short: 0 });
  expect(say("top up ops with 200k from profit").card).toMatchObject({ from: "silo:profit", to: "silo:ops", amount: 20_000_000 });
  expect(say("move everything from ops to profit").card).toMatchObject({ amount: 41_200_000 });
  expect(say("profit", say("move 200k to ops").draft).card).toMatchObject({ from: "silo:profit", to: "silo:ops" });
  expect(say("send @ada 500k for rent").card).toMatchObject({ short: 8_805_000 });
  expect(say("split 10/40/30/20").card).toMatchObject({ shares: [{ bps: 0 }, { bps: 1000 }, { bps: 4000 }, { bps: 3000 }, { bps: 2000 }] });
  expect(say("put 20% in tax").card).toMatchObject({ shares: [{ bps: 0 }, { bps: 2000 }, { bps: 3500 }, { bps: 2700 }, { bps: 1800 }] });
  expect(say("60% to tax and 60% to ops").say).toContain("120%");
  expect(say("take back tunde's money").card).toMatchObject({ type: "take", sends: [{ id: "snd_1" }] });
  expect(say("cancel @ada").say).toContain("nothing waiting");
  expect(say("how much is in tax?").say).toBe("Tax has ₦1,840,000.");
  expect(say("what did I spend this week").card).toEqual({ type: "week", side: "out" });
  expect(say("how much did we make").card).toEqual({ type: "week", side: "in" });
  expect(say("make a 100k ads card on ops").card).toEqual({ type: "card", name: "Ads", silo: "silo:ops", limit: 10_000_000 });
  expect(say("what did i pay ada").card).toEqual({ type: "sends" });
  expect(say("blah").chips!.length).toBe(4);
});

test("getting paid, rules, payday and new silos", () => {
  expect(say("request 200k from Kora Foods for branding").card).toEqual({ type: "request", name: "Kora Foods", amount: 20_000_000, note: "Branding" });
  expect(say("invoice Kora Foods 500k for the website").card).toEqual({ type: "request", name: "Kora Foods", amount: 50_000_000, note: "Website" });
  expect(say("ask Kora Foods for 200k for branding").card).toEqual({ type: "request", name: "Kora Foods", amount: 20_000_000, note: "Branding" });
  let r = say("request a payment"); expect(r.say).toBe("Who should pay you?");
  r = say("Kora Foods", r.draft); r = say("200k", r.draft); r = say("branding", r.draft);
  expect(r.card).toMatchObject({ type: "request", name: "Kora Foods", amount: 20_000_000 });
  expect(say("when ops falls below 300k, fill it to 600k from profit").card).toEqual({ type: "refill", from: "silo:profit", to: "silo:ops", floor: 30_000_000, target: 60_000_000 });
  expect(say("refill ops to 600k from profit when it drops below 300k").card).toEqual({ type: "refill", from: "silo:profit", to: "silo:ops", floor: 30_000_000, target: 60_000_000 });
  expect(say("every month on the 5th move 100k from profit to tax").card).toEqual({ type: "monthly", from: "silo:profit", to: "silo:tax", amount: 10_000_000, day: 5 });
  expect(say("pay ada 650k every month").card).toEqual({ type: "payroll", to: "@ada", name: "Ada Obi", amount: 65_000_000 });
  for (const t of ["run payday", "pay salaries", "pay everyone"]) expect(say(t).card).toEqual({ type: "payday" });
  expect(say("what's my account number").card).toEqual({ type: "account" });
  expect(say("add a silo called marketing").card).toEqual({ type: "silo", name: "Marketing" });
  expect(say("make a new tax reserve silo").card).toEqual({ type: "silo", name: "Tax Reserve" });
  expect(say("show my rules").card).toEqual({ type: "rules" });
  expect(say("how much is in payroll").card).toEqual({ type: "silos", focus: "silo:payroll" });
  const more = { ...c, silos: [...c.silos, { code: "silo:tax_reserve", name: "Tax reserve", balance: 100 }] };
  expect(reply("move 10k from ops to tax reserve", null, more).card).toMatchObject({ to: "silo:tax_reserve" });
});

test("shares always add up", () => {
  for (let i = 0; i < 2000; i++) {
    const w = Array.from({ length: 1 + (i % 6) }, () => Math.floor(Math.random() * 5000)), t = Math.floor(Math.random() * 1e9);
    expect(spread(t, w).reduce((a, b) => a + b, 0)).toBe(t);
  }
});

test("talking never moves money, and a forged draft can't break it", async () => {
  const k = kit();
  await k.fund();
  const before = [await k.balances(), k.fake.calls.length];
  for (const text of ["send zainab@example.com 85k for logo", "move 10k from ops to tax", "put 20% in tax", "take it back", "<img src=x onerror=1>"]) {
    const r = await k.api("POST", "/chat", { text });
    expect(r.status).toBe(200);
  }
  for (const draft of [{ kind: "pay", need: "note" }, { kind: "move", need: "from", from: "outside:in", amounts: [-1, "x"] }, { kind: "pay", need: "amount", who: [null, 4] }, "x", [], 7]) {
    expect((await k.api("POST", "/chat", { text: "50k", draft })).status).toBe(200);
  }
  expect([await k.balances(), k.fake.calls.length]).toEqual(before);
  expect((await k.api("GET", "/sends")).body.sends).toEqual([]);
  expect((await k.app.request("/api/chat", { method: "POST", body: '{"text":"hi"}' })).status).toBe(401);
});

test("the week and the last split agree with the ledger", async () => {
  const k = kit();
  await k.fund();
  k.wait(3 * 86_400_000);
  await k.fund(500_000);
  await k.send();
  const w = (await k.api("GET", "/week")).body;
  expect(w.days.length).toBe(7);
  const sum = (side: string) => w.days.flatMap((x: any) => Object.values(x[side])).reduce((a: number, b: any) => a + b, 0);
  expect(sum("in")).toBe(99_970_000 + 49_970_000);
  expect(sum("out")).toBe(8_505_000);
  expect(w.days[6].out).toEqual({ "silo:ops": 8_505_000 });
  const last = (await k.api("GET", "/state")).body.last_in;
  expect(last.parts.reduce((n: number, p: any) => n + p.amount, 0)).toBe(last.gross - last.fee);
  const day = (await k.api("GET", `/day/${w.today}`)).body;
  expect([day.in.length, day.out.length]).toEqual([1, 1]);
  expect((await k.api("GET", "/people")).body.people).toMatchObject([{ email: "zainab@example.com", ready: false, paid: 0 }]);
});
