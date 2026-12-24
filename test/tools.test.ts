import { expect, test } from "bun:test";
import { nextMonthly } from "../src/days";
import { runRules } from "../src/rules";
import { kit } from "./kit";
const DAY = 86_400_000;
const lagos = (s: string) => Date.parse(`${s}T00:00:00+01:00`);

test("a request is paid by its own checkout, once, and only in full", async () => {
  const k = kit();
  const ask = { key: "a", name: "Kora Foods", amount: "200000", note: "Branding" };
  const r = (await k.api("POST", "/requests", ask)).body;
  expect((await k.api("POST", "/requests", ask)).body.id).toBe(r.id);
  expect((await k.api("POST", "/requests", { ...ask, amount: "1" + ask.amount })).status).toBe(409);
  const tap = async () => ((await (await k.app.request(`/pay/${r.id}`, { method: "POST" })).json()) as any).secret;
  const [a, b] = await Promise.all([tap(), tap()]); // a second tap mid-flight may be told to try again
  expect([a, undefined]).toContain(b); expect(await tap()).toBe(a); expect(k.fake.checkouts.length).toBe(1);
  k.wait(2 * DAY); // that checkout has run out
  expect(await tap()).not.toBe(a);
  const page = async () => (await k.app.request(`/pay/${r.id}`)).text();
  expect(await page()).toContain("₦200,000 to Northwind Labs");
  k.fake.payCheckout(k.fake.checkouts[1]!.id, "Kora", 10_000_00); await k.hooks();
  expect((await k.api("GET", "/requests")).body.requests[0].status).toBe("open"); // ₦10,000 isn't ₦200,000
  k.fake.payCheckout(k.fake.checkouts[1]!.id, "Kora"); await k.hooks();
  expect((await k.api("GET", "/requests")).body.requests[0].status).toBe("paid");
  expect(await page()).toContain("Paid. Thank you.");
  expect((await k.api("POST", `/requests/${r.id}/cancel`)).status).toBe(409);
  const x = await k.reconcile(); expect(x.ledger).toBe(x.bachs); expect(x.zero).toBe(0);
});

test("money that arrives after a request is closed still counts", async () => {
  const k = kit();
  const r = (await k.api("POST", "/requests", { key: "a", name: "Kora", amount: "5000", note: "x" })).body;
  await k.app.request(`/pay/${r.id}`, { method: "POST" });
  expect((await k.api("POST", `/requests/${r.id}/cancel`)).body.status).toBe("cancelled");
  expect((await k.app.request(`/pay/${r.id}`, { method: "POST" })).status).toBe(409);
  k.fake.payCheckout(k.fake.checkouts[0]!.id, "Kora"); await k.hooks();
  expect((await k.api("GET", "/requests")).body.requests[0].status).toBe("paid");
});

test("a lost checkout answer never makes a second checkout", async () => {
  const k = kit();
  const r = (await k.api("POST", "/requests", { key: "a", name: "Kora", amount: "5000", note: "x" })).body;
  k.fake.failNext(/checkout/, "lost");
  expect((await k.app.request(`/pay/${r.id}`, { method: "POST" })).status).toBe(409);
  expect((await k.app.request(`/pay/${r.id}`, { method: "POST" })).status).toBe(200);
  expect(k.fake.checkouts.length).toBe(1);
});

test("a refill fires once however many workers look, and waits when the source is short", async () => {
  const k = kit(); await k.fund(); // ops 299,910  profit 199,940
  const rule = { kind: "refill", from: "silo:profit", to: "silo:ops", floor: "300000", target: "350000" };
  expect((await k.api("POST", "/rules", rule)).status).toBe(201);
  expect((await k.balances())["silo:ops"]).toBe(35_000_000);
  await k.api("POST", "/moves", { key: "m", from: "silo:ops", to: "silo:tax", amount: "60000" });
  expect((await k.balances())["silo:ops"]).toBe(35_000_000);
  await k.d.db.prepare("INSERT INTO entries (key, from_account, to_account, amount, memo, at) VALUES ('t','silo:ops','silo:tax',6000000,'t',0)").run();
  await Promise.all(Array.from({ length: 8 }, () => runRules(k.d)));
  expect((await k.balances())["silo:ops"]).toBe(35_000_000);
  await k.api("POST", "/moves", { key: "n", from: "silo:ops", to: "silo:tax", amount: "250000" });
  expect((await k.balances())["silo:ops"]).toBe(10_000_000);
  expect((await k.api("GET", "/rules")).body.rules[0].last_error).toContain("Profit doesn't have enough");
  await k.fund(5_000_000); await k.tick();
  expect((await k.api("GET", "/rules")).body.rules[0].last_error).toBeNull();
});

test("refills can't chase each other", async () => {
  const k = kit();
  const refill = (from: string, to: string) => k.api("POST", "/rules", { kind: "refill", from: `silo:${from}`, to: `silo:${to}`, floor: "100", target: "200" });
  expect([(await refill("profit", "ops")).status, (await refill("tax", "profit")).status]).toEqual([201, 201]);
  expect((await refill("ops", "tax")).body.error).toBe("RULE_LOOP");
  expect((await refill("tax", "ops")).body.error).toBe("RULE_EXISTS");
});

test("a monthly move runs once a month, on Lagos time", async () => {
  expect(nextMonthly(lagos("2026-12-23"), 5)).toBe(lagos("2027-01-05"));
  expect(nextMonthly(lagos("2027-01-05"), 5)).toBe(lagos("2027-02-05"));
  expect(nextMonthly(lagos("2027-01-05") - 1, 5)).toBe(lagos("2027-01-05"));
  const k = kit(); await k.fund();
  const r = (await k.api("POST", "/rules", { kind: "monthly", from: "silo:profit", to: "silo:tax", amount: "1000", day: 5 })).body;
  const tax = async () => (await k.balances())["silo:tax"]!;
  const was = await tax();
  await k.tick(); expect(await tax()).toBe(was);
  k.wait(14 * DAY); await Promise.all([k.tick(), k.tick()]); await k.tick(); expect(await tax()).toBe(was + 100_000);
  await k.api("PATCH", `/rules/${r.id}`, { active: false });
  k.wait(62 * DAY); await k.tick(); expect(await tax()).toBe(was + 100_000);
  await k.api("PATCH", `/rules/${r.id}`, { active: true }); await k.tick(); expect(await tax()).toBe(was + 100_000); // missed months stay missed
});

test("payday pays each person once a month, only for the total that was approved", async () => {
  const k = kit(); await k.fund();
  await k.api("POST", "/payday/people", { to: "ada@example.com", name: "Ada Obi", amount: "150000" });
  const p = (await k.api("POST", "/payday/people", { to: "tunde@example.com", name: "Tunde Bello", amount: "100000" })).body;
  expect([p.total, p.left, p.short, p.month, p.due]).toEqual([25_010_000, 2, 0, "2026-12", false]);
  expect((await k.api("POST", "/payday/run", { month: p.month, total: "250000" })).body.error).toBe("CHANGED");
  const runs = await Promise.all([1, 2, 3].map(() => k.api("POST", "/payday/run", { month: p.month, total: "250100" })));
  expect(runs.some((r) => r.status === 200)).toBe(true);
  expect((await k.api("GET", "/sends")).body.sends.length).toBe(2);
  expect((await k.balances()).held).toBe(25_010_000);
  expect((await k.api("GET", "/payday")).body.left).toBe(0);
  expect((await k.api("POST", "/payday/run", { month: p.month, total: "0" })).body.error).toBe("NOTHING_DUE");
  k.wait(33 * DAY); await k.tick(); await k.tick(); // January: December's unclaimed pay has gone back
  expect((await k.api("GET", "/payday")).body).toMatchObject({ month: "2027-01", left: 2, due: true });
});

test("silos, cards, account number and a silo's history", async () => {
  const k = kit(); await k.fund();
  expect((await k.api("POST", "/silos", { name: "Marketing" })).body.silos.at(-1)).toMatchObject({ code: "silo:marketing", balance: 0 });
  expect((await k.api("POST", "/silos", { name: "marketing" })).status).toBe(409);
  expect((await k.api("POST", "/silos", { name: "<b>" })).status).toBe(400);
  expect((await k.api("PUT", "/split", { shares: [{ silo: "silo:marketing", bps: 10_000 }] })).status).toBe(200);
  await k.fund(1000); expect((await k.balances())["silo:marketing"]).toBe(99_000);
  const card = (await k.api("POST", "/cards", { name: "Ads", silo: "silo:marketing", limit: "100000" })).body;
  expect((await k.api("PATCH", `/cards/${card.id}`, { frozen: true })).body).toMatchObject({ frozen: 1, monthly_limit: 10_000_000 });
  expect((await k.api("POST", "/cards", { name: "Ads", silo: "silo:ops", limit: "0" })).status).toBe(400);
  expect((await k.api("GET", "/account-number")).body.account).toBeNull();
  expect((await k.api("POST", "/account-number")).body.account.account_number).toBe("9002847361");
  for (let i = 0; i < 40; i++) await k.api("POST", "/moves", { key: `h${i}`, from: "silo:tax", to: "silo:ops", amount: "1" });
  const one = (await k.api("GET", "/silos/silo:tax/entries")).body, two = (await k.api("GET", `/silos/silo:tax/entries?before=${one.before}`)).body;
  expect([one.entries.length, two.entries.length, two.before]).toEqual([30, 11, null]);
  expect(new Set([...one.entries, ...two.entries].map((e: any) => e.id)).size).toBe(41);
});

test("the owner's cookie works only from our own page", async () => {
  const k = kit(), origin = "https://silos.test";
  const sign = (token: string, from = origin) => k.app.request("/session", { method: "POST", headers: { origin: from, "content-type": "application/json" }, body: JSON.stringify({ token }) });
  expect([(await sign("wrong")).status, (await sign("owner-token-for-tests-0123456789", "https://evil.test")).status]).toEqual([401, 401]);
  const set = (await sign("owner-token-for-tests-0123456789")).headers.get("set-cookie")!;
  expect(set).toMatch(/HttpOnly.*Secure.*SameSite=Strict/);
  const cookie = set.split(";")[0]!;
  const go = (method: string, headers: Record<string, string>) => k.app.request("/api/silos", { method, headers: { cookie, ...headers }, body: method === "POST" ? '{"name":"Fun"}' : undefined });
  expect((await k.app.request("/api/state", { headers: { cookie } })).status).toBe(200);
  expect([(await go("POST", {})).status, (await go("POST", { origin: "https://evil.test" })).status, (await go("POST", { origin })).status]).toEqual([401, 401, 201]);
  k.wait(13 * 3_600_000);
  expect((await k.app.request("/api/state", { headers: { cookie } })).status).toBe(401);
});

test("a payment whose webhook is lost is found by the clock, once", async () => {
  const k = kit();
  const r = (await k.api("POST", "/requests", { key: "a", name: "Kora Foods", amount: "200000", note: "Branding" })).body;
  await k.app.request(`/pay/${r.id}`, { method: "POST" });
  k.fake.payCheckout(k.fake.checkouts[0]!.id, "Kora");
  const late = k.fake.events.splice(0);
  await k.tick(); await k.tick();
  expect((await k.api("GET", "/requests")).body.requests[0].status).toBe("paid");
  k.fake.events.push(...late); await k.hooks(); // and the webhook turns up after all
  const x = await k.reconcile(); expect(x.ledger).toBe(198_000 * 100); expect(x.bachs).toBe(x.ledger);
});

test("the fee comes off once, whichever way Bachs writes the settlement", async () => {
  for (const settled of ["1000000.00", "998000.00"]) { // the sandbox's shape, then the shape in the docs
    const k = kit(); k.fake.platform = 998_000_00;
    const body = JSON.stringify({ id: "evt_1", type: "collection.succeeded", data: { charge_id: "ch_1", reference: null, amount: "1000000.00", currency: "NGN", settlement_amount: settled, settlement_currency: "NGN", processing_fee: "2000.00", fee_bearer: "merchant", customer: {} } });
    expect((await k.post(body, await k.fake.sign(body))).status).toBe(200);
    expect((await k.reconcile()).ledger).toBe(998_000_00);
  }
});
