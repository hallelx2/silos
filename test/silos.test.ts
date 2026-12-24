import { describe, expect, test } from "bun:test";
import { Bachs, BachsUnknown } from "../src/bachs";
import { entry } from "../src/ledger";
import { SEND_MOVES } from "../src/machine";
import { deliverMail } from "../src/mail";
import { allocate } from "../src/money";
import { namesAgree } from "../src/names";
import { advance, cancelSend, createSend } from "../src/sends";
import { kit } from "./kit";

const N = 100;
const DAY = 86_400_000;
const balanced = async (k: ReturnType<typeof kit>) => {
  const r = await k.reconcile();
  expect(r.ledger).toBe(r.bachs);
  expect(r.zero).toBe(0);
};

describe("money in", () => {
  test("₦1,000,000 arrives as ₦999,700 and splits exactly", async () => {
    const k = kit();
    await k.fund();
    expect(await k.balances()).toMatchObject({ "silo:main": 0, "silo:tax": 99_970 * N, "silo:payroll": 399_880 * N, "silo:ops": 299_910 * N, "silo:profit": 199_940 * N, "outside:fees": 300 * N });
    await balanced(k);
  });
  test("a held deposit isn't split until Bachs says it's available", async () => {
    const k = kit();
    k.fake.customerPays(6_000_000 * N, "Big Client", true);
    await k.hooks();
    expect((await k.balances())["silo:ops"]).toBe(0);
    await k.tick();
    expect((await k.balances())["silo:ops"]).toBe(0);
    k.fake.releaseHeld();
    await k.tick();
    expect((await k.balances())["silo:ops"]).toBe((6_000_000 - 300) * N * 0.3);
    await balanced(k);
  });
  test("the same webhook five times at once splits once", async () => {
    const k = kit();
    k.fake.customerPays(1_000_000 * N, "Kora Foods");
    const e = k.fake.events[0]!;
    const sig = await k.fake.sign(e.body);
    await Promise.all(Array.from({ length: 5 }, () => k.post(e.body, sig)));
    await k.post(e.body.replace(e.id, "evt_other"), await k.fake.sign(e.body.replace(e.id, "evt_other"))); // same charge, new event id
    expect((await k.balances())["silo:ops"]).toBe(299_910 * N);
  });
  test("a handler that fails is finished by the next delivery", async () => {
    const k = kit();
    k.fake.customerPays(1_000_000 * N, "Kora Foods");
    const e = k.fake.events[0]!;
    k.fake.failNext(/balances/, "down");
    expect((await k.post(e.body, await k.fake.sign(e.body))).status).toBe(500);
    expect((await k.balances())["silo:ops"]).toBe(0);
    expect((await k.post(e.body, await k.fake.sign(e.body))).status).toBe(200);
    expect((await k.balances())["silo:ops"]).toBe(299_910 * N);
  });
  test("forged, altered and old webhooks are refused", async () => {
    const k = kit();
    k.fake.customerPays(1_000_000 * N, "Kora Foods");
    const { body } = k.fake.events[0]!;
    const sig = await k.fake.sign(body);
    expect((await k.post(body, "t=1,v1=00")).status).toBe(400);
    expect((await k.post(body.replace("Kora", "Evil"), sig)).status).toBe(400);
    k.wait(6 * 60_000);
    expect((await k.post(body, sig)).status).toBe(400);
  });
  test("splits always sum to the total", () => {
    const shares = [{ silo: "a", bps: 3333 }, { silo: "b", bps: 3333 }, { silo: "c", bps: 3334 }];
    for (let n = 0; n < 5000; n += 7) expect(allocate(n, shares).reduce((s, x) => s + x.amount, 0)).toBe(n);
  });
});

describe("sending by email", () => {
  test("the whole journey, then the second payment needs nothing", async () => {
    const k = kit();
    await k.fund();
    const s = await k.send();
    expect(s.status).toBe(201);
    expect(s.body.status).toBe("waiting");
    expect(await k.balances()).toMatchObject({ "silo:ops": (299_910 - 85_050) * N, held: 85_050 * N });
    expect(k.fake.accounts.size).toBe(0); // nobody is signed up to anything until they claim
    await balanced(k);

    const z = await k.claimant(s.body.id);
    expect(await (await z.go("GET", "")).text()).toContain("85,000</p>");
    await z.signIn();
    expect(await k.status(s.body.id)).toBe("claimed");
    await z.addBank("0123456789", "MUSA ZAINAB ADEOLA");
    expect(await k.status(s.body.id)).toBe("sending");
    await balanced(k);
    k.fake.settlePayouts();
    await k.hooks();
    expect(await k.status(s.body.id)).toBe("paid");
    expect(await k.balances()).toMatchObject({ held: 0, transit: 0, fees_pending: 0, "outside:out": 85_000 * N, "outside:fees": 350 * N });
    expect(k.mailTo("zainab@example.com", /paid you ₦85,000/)).toHaveLength(1);
    expect(k.mailTo("founder@northwind.example", /received ₦85,000/)).toHaveLength(1);
    await balanced(k);

    const again = await k.send({ amount: "20000" });
    expect(again.body.status).toBe("sending");
    k.fake.settlePayouts();
    await k.hooks();
    expect(await k.status(again.body.id)).toBe("paid");
    expect(k.mailTo("zainab@example.com", /sent you/)).toHaveLength(1); // no second claim email
    await balanced(k);
  });

  test("two sends at once can't overdraw a silo", async () => {
    const k = kit();
    await k.fund();
    const r = await Promise.all([k.send({ amount: "200000" }), k.send({ amount: "200000", to: "b@example.com" })]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409]);
    expect((await k.balances())["silo:ops"]).toBe((299_910 - 200_050) * N);
    await balanced(k);
  });

  test("the same request twice makes one payment; the same key for a different one is refused", async () => {
    const k = kit();
    await k.fund();
    const [a, b] = await Promise.all([k.send({ key: "x" }), k.send({ key: "x" })]);
    expect(a.body.id).toBe(b.body.id);
    expect((await k.balances()).held).toBe(85_050 * N);
    expect((await k.send({ key: "x", amount: "1000" })).body.error).toBe("KEY_REUSED");
  });

  test("cancel against claim has one winner", async () => {
    for (let i = 0; i < 6; i++) {
      const k = kit();
      await k.fund();
      const { body } = await k.send();
      const z = await k.claimant(body.id);
      await z.go("POST", "/code");
      await Promise.all(i % 2 ? [z.go("POST", "/verify", { code: z.code() }), k.api("POST", `/sends/${body.id}/cancel`)] : [k.api("POST", `/sends/${body.id}/cancel`), z.go("POST", "/verify", { code: z.code() })]);
      const st = await k.status(body.id);
      expect(["claimed", "cancelled"]).toContain(st);
      expect((await k.balances()).held).toBe(st === "cancelled" ? 0 : 85_050 * N);
      await balanced(k);
    }
  });

  test("once it's sending it can't be cancelled", async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    const z = await k.claimant(body.id);
    await z.signIn();
    await z.addBank("0123456789", "Zainab Musa");
    expect((await k.api("POST", `/sends/${body.id}/cancel`)).status).toBe(409);
  });

  test("unclaimed: a reminder, then the money comes back after 7 days", async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    k.wait(5.5 * DAY);
    await k.tick();
    await k.tick();
    expect(k.mailTo("zainab@example.com", /still waiting/)).toHaveLength(1);
    expect(await k.status(body.id)).toBe("waiting");
    k.wait(1.6 * DAY);
    await k.tick();
    await k.tick();
    expect(await k.status(body.id)).toBe("expired");
    expect((await k.balances())["silo:ops"]).toBe(299_910 * N);
    expect(k.mailTo("founder@northwind.example", /didn't claim/)).toHaveLength(1);
    await balanced(k);
  });

  test("a different account holder stops the payment until the sender says yes", async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    const z = await k.claimant(body.id);
    await z.signIn();
    await z.addBank("0123456789", "CHIDI OKAFOR");
    expect(await k.status(body.id)).toBe("review");
    expect(k.fake.transfers).toHaveLength(0);
    expect(k.mailTo("founder@northwind.example", /Check the name/)[0]!.text).toContain("CHIDI OKAFOR");
    expect((await k.api("POST", `/sends/${body.id}/confirm`, { holder_name: "ZAINAB MUSA" })).status).toBe(409); // must confirm the name shown
    expect((await k.api("POST", `/sends/${body.id}/confirm`, { holder_name: "CHIDI OKAFOR" })).body.status).toBe("sending");
    await balanced(k);
  });
});

describe("when Bachs misbehaves", () => {
  const ready = async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    const z = await k.claimant(body.id);
    await z.signIn();
    return { k, z, id: body.id as string };
  };
  for (const [name, match] of [["transfer", /POST \/v1\/transfers/], ["payout", /POST \/v1\/payouts$/]] as const) {
    for (const kind of ["lost", "down"] as const) {
      test(`${name} ${kind === "lost" ? "worked but the answer was lost" : "was down"}: paid exactly once`, async () => {
        const { k, z, id } = await ready();
        k.fake.failNext(match, kind);
        await z.addBank("0123456789", "Zainab Musa");
        expect(await k.status(id)).toBe("sending");
        k.wait(25 * 3_600_000); // Bachs has forgotten the idempotency key by now
        (k.fake as any).cache.clear();
        await k.tick();
        k.fake.settlePayouts();
        await k.hooks();
        await k.tick();
        expect(await k.status(id)).toBe("paid");
        expect(k.fake.transfers).toHaveLength(1);
        expect(k.fake.payouts).toHaveLength(1);
        await balanced(k);
      });
    }
  }
  test("the payout webhook never comes: polling finishes it", async () => {
    const { k, z, id } = await ready();
    await z.addBank("0123456789", "Zainab Musa");
    k.fake.settlePayouts();
    k.fake.events.length = 0;
    k.wait(3 * 60_000);
    await k.tick();
    expect(await k.status(id)).toBe("paid");
    await balanced(k);
  });
  test("many workers advancing one payment pay once", async () => {
    const { k, z, id } = await ready();
    k.fake.failNext(/POST \/v1\/transfers/, "down");
    await z.addBank("0123456789", "Zainab Musa");
    await Promise.all(Array.from({ length: 8 }, () => advance(k.d, id)));
    expect(k.fake.transfers).toHaveLength(1);
    expect(k.fake.payouts).toHaveLength(1);
    await balanced(k);
  });
  test("rejected by the bank, fixed by the person, paid once", async () => {
    const { k, z, id } = await ready();
    await z.addBank("0001112224", "Zainab Musa");
    k.fake.settlePayouts();
    await k.hooks();
    expect(await k.status(id)).toBe("failed");
    expect(k.mailTo("zainab@example.com", /couldn't pay you/)).toHaveLength(1);
    await balanced(k);
    await z.addBank("0123456789", "Zainab Musa");
    expect(await k.status(id)).toBe("sending");
    k.fake.settlePayouts();
    await k.hooks();
    expect(await k.status(id)).toBe("paid");
    expect(k.fake.transfers).toHaveLength(1); // the money was already with them
    expect((await k.balances())["outside:fees"]).toBe(350 * N);
    await balanced(k);
  });
  test("rejected by the bank, taken back, even if that answer is lost too", async () => {
    const { k, z, id } = await ready();
    await z.addBank("0001112224", "Zainab Musa");
    k.fake.settlePayouts();
    await k.hooks();
    k.fake.failNext(/POST \/v1\/transfers/, "lost");
    expect((await k.api("POST", `/sends/${id}/cancel`)).body.status).toBe("returning");
    k.wait(25 * 3_600_000);
    (k.fake as any).cache.clear();
    await k.tick();
    expect(await k.status(id)).toBe("returned");
    expect((await k.balances())["silo:ops"]).toBe(299_910 * N);
    expect((await k.reconcile()).people).toBe(0);
    await balanced(k);
  });
  test("switching accounts mid-payment can't redirect money past the name check", async () => {
    const { k, z, id } = await ready();
    k.fake.failNext(/POST \/v1\/transfers/, "down");
    await z.addBank("0123456789", "Zainab Musa");
    expect(await k.status(id)).toBe("sending");
    k.fake.addBank([...k.fake.accounts.keys()][0]!, "9999999999", "SOMEONE ELSE"); // from a Bachs page they still had open
    await k.hooks();
    k.wait(60_000);
    await k.tick();
    k.fake.settlePayouts();
    await k.hooks();
    expect(k.fake.payouts.map((p) => p.to)).toEqual(["0123456789"]);
    expect(k.mailTo("founder@northwind.example", /received/)[0]!.text).toContain("Zainab Musa, account ending 6789");
    expect((await k.send({ amount: "1000" })).body.status).toBe("review"); // the new account is asked about next time
    await balanced(k);
  });
  for (const answer of [{ error_code: "IDEMPOTENCY_CONFLICT", detail: "Key used with a different request" }, { error_code: "", detail: "Reference already exists for this organization" }]) {
    test(`"${answer.detail}" means it may have been paid, so it isn't called a failure`, async () => {
      const b = new Bachs({ key: "sk_sandbox_x", fetch: async () => Response.json(answer, { status: 409 }) });
      expect(b.payout({ account: "a", destination: "d", amount: "1.00", reference: "r", narration: "n" })).rejects.toBeInstanceOf(BachsUnknown);
    });
  }
  test("an old attempt's failure can't undo a newer attempt", async () => {
    const { k, z, id } = await ready();
    await z.addBank("0001112224", "Zainab Musa");
    k.fake.settlePayouts();
    const old = k.fake.events[0]!.body;
    await k.hooks();
    await z.addBank("0123456789", "Zainab Musa");
    const late = old.replace(/evt_\d+/, "evt_late");
    await k.post(late, await k.fake.sign(late));
    expect(await k.status(id)).toBe("sending");
    await balanced(k);
  });
});

describe("usernames", () => {
  const paid = async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    const z = await k.claimant(body.id);
    await z.signIn();
    await z.addBank("0123456789", "Zainab Musa");
    return { k, z };
  };
  test("pick one once, then get paid at it", async () => {
    const { k, z } = await paid();
    expect((await z.go("POST", "/username", { username: "@Zainab" })).status).toBe(303);
    await z.go("POST", "/username", { username: "other" });
    expect((await k.api("GET", "/people/zainab")).body).toMatchObject({ username: "zainab", name: "Zainab Musa", account_last4: "6789" });
    const s = await k.send({ to: "@zainab", name: undefined, amount: "5000" });
    expect(s.body).toMatchObject({ status: "sending", email: "zainab@example.com" });
    expect((await k.send({ to: "@nobody" })).body.error).toBe("NO_SUCH_USER");
    expect(() => k.d1.sqlite.exec("UPDATE people SET username = 'thief'")).toThrow(/permanent/);
  });
  test("no posing as a bank, no odd characters, and only after the code", async () => {
    const { k, z } = await paid();
    for (const bad of ["gtbank_ng", "support", "a", "zаinab", "<b>x"]) expect((await z.go("POST", "/username", { username: bad })).status).toBe(400);
    const s = await k.send({ to: "new@example.com", name: "New Person" });
    const stranger = await k.claimant(s.body.id);
    await stranger.go("POST", "/username", { username: "sneaky" });
    expect((await k.api("GET", "/people/sneaky")).status).toBe(404);
  });
});

describe("safety", () => {
  test("a code allows five tries, even in parallel, and dies after ten minutes", async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    const z = await k.claimant(body.id);
    await z.go("POST", "/code");
    const right = z.code();
    const wrong = right === "000000" ? "000001" : "000000";
    await Promise.all(Array.from({ length: 5 }, () => z.go("POST", "/verify", { code: wrong })));
    await z.go("POST", "/verify", { code: right });
    expect(await k.status(body.id)).toBe("waiting");
    await z.go("POST", "/code");
    k.wait(11 * 60_000);
    await z.go("POST", "/verify", { code: z.code() });
    expect(await k.status(body.id)).toBe("waiting");
    for (let i = 0; i < 3; i++) await z.go("POST", "/code");
    expect((await z.go("POST", "/code")).status).toBe(429);
  });
  test("opening a link does nothing, a wrong token shows nothing, and account details need the code", async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    const z = await k.claimant(body.id);
    await z.go("GET", "");
    expect(k.mailTo("zainab@example.com", /code/)).toHaveLength(0);
    expect((await k.app.request(`/claim/${body.id}?t=${"0".repeat(48)}`)).status).toBe(404);
    expect((await z.go("POST", "/bank")).headers.get("location")).toContain("/claim/"); // back to the code, not to Bachs
    await z.signIn();
    await z.addBank("0123456789", "Zainab Musa");
    const stranger = await k.claimant(body.id); // same link, no session
    expect(await (await stranger.go("GET", "")).text()).not.toContain("6789");
  });
  test("no link token or code is readable in the database", async () => {
    const k = kit();
    await k.fund();
    const { body } = await k.send();
    const z = await k.claimant(body.id);
    await z.go("POST", "/code");
    const token = k.inbox[0]!.text.match(/t=([0-9a-f]+)/)![1]!;
    const dump = ["claim_codes", "outbox", "sends", "people"].map((t) => JSON.stringify(k.d1.sqlite.query(`SELECT * FROM ${t}`).all())).join();
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(`"${z.code()}"`);
  });
  test("emails escape what people type and never carry a Bachs link", async () => {
    const k = kit();
    await k.fund();
    await k.send({ note: '<img src=x onerror="1">', name: "Zainab\r\nBcc: all@example.com" });
    const m = k.inbox[0]!;
    expect(m.html).not.toContain("<img");
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(k.inbox.map((x) => x.html + x.text).join()).not.toContain("bachs.io");
  });
  test("a mail outage delays email, never money, and is never lost", async () => {
    const k = kit();
    await k.fund();
    k.mail.down = true;
    expect((await k.send()).status).toBe(201);
    expect(k.inbox).toHaveLength(0);
    k.mail.down = false;
    k.wait(5 * 60_000);
    await k.tick();
    expect(k.mailTo("zainab@example.com", /sent you/)).toHaveLength(1);
    k.mail.down = true;
    await k.send({ to: "b@example.com", name: "B Person" });
    for (let i = 0; i < 9; i++) { k.wait(6 * 3_600_000); await deliverMail(k.d); }
    expect((await k.api("GET", "/state")).body.emails_failed).toBe(1);
  });
  test("live keys, strangers and the business's own domain are refused", async () => {
    const k = kit();
    expect(() => new Bachs({ key: "sk_live_x" })).toThrow(/sandbox/);
    expect((await k.app.request("/api/state")).status).toBe(401);
    await k.fund();
    expect((await k.send({ to: "ada@northwind.example" })).body.error).toBe("OWN_EMAIL");
    expect((await k.send({ note: " " })).body.error).toBe("NO_REASON");
    expect((await k.send({ amount: "99.99" })).body.error).toBe("BAD_AMOUNT");
  });
  test("the database refuses undeclared moves, overdrafts and edits, and matches the code's machine", async () => {
    const k = kit();
    await k.fund();
    const s = await createSend(k.d, { key: "k", to: "z@example.com", name: "Z Person", silo: "silo:ops", amount: 50_000 * N, note: "Edits" });
    await cancelSend(k.d, s.id);
    for (const to of ["waiting", "paid", "sending"]) expect(() => k.d1.sqlite.exec(`UPDATE sends SET status = '${to}' WHERE id = '${s.id}'`)).toThrow(/illegal send move|needs a checked account/);
    expect(() => k.d1.sqlite.exec("UPDATE entries SET amount = 1")).toThrow(/append-only/);
    // The replay-safe form of an entry must still refuse an overdraft.
    expect(k.d.db.batch([entry(k.d, { key: "over", from: "silo:tax", to: "silo:ops", amount: 10 ** 12, memo: "x" }, true)])).rejects.toThrow(/CHECK/);
    const db = (k.d1.sqlite.query("SELECT a, b FROM send_moves ORDER BY a, b").all() as { a: string; b: string }[]).map((r) => `${r.a}>${r.b}`);
    expect(db).toEqual(Object.entries(SEND_MOVES).flatMap(([a, bs]) => bs.map((b) => `${a}>${b}`)).sort());
    await balanced(k);
  });
  test("names", () => {
    for (const [a, b] of [["Zainab Musa", "MUSA, ZAINAB ADEOLA"], ["Tunde", "BELLO TUNDE"], ["Mrs Chioma Eze", "CHIOMA N. EZE"], ["Olúwaṣeun Adé", "OLUWASEUN ADE"]]) expect(namesAgree(a!, b!)).toBe(true);
    for (const [a, b] of [["Zainab Musa", "Zainab Bello"], ["Ada Obi", "Test Bank Account - Success"], ["Ada", ""]]) expect(namesAgree(a!, b!)).toBe(false);
  });
});

describe("adding an account on our own page", () => {
  test("a wrong number is caught, a stranger's name is shown, and guessing is capped", async () => {
    const k = kit(); await k.fund();
    const { body } = await k.send(); const z = await k.claimant(body.id); await z.signIn();
    expect(await (await z.go("GET", "")).text()).toContain("GTBank Plc");
    for (const [bank, number] of [["058", "0123456789"], ["058", "12"], ["nope", "0123456789"], ["", ""]]) expect((await z.go("POST", "/bank", { bank: bank!, number: number! })).status).toBe(400);
    k.fake.holders.set("0123456789", "<b>Musa Bello</b>");
    const page = await (await z.go("POST", "/bank", { bank: "058", number: "0123456789" })).text();
    expect(page).toContain("&#60;b&#62;Musa Bello"); expect(k.fake.accounts.size).toBe(0); // nothing is saved by looking
    for (let i = 0; i < 25; i++) await z.go("POST", "/bank", { bank: "058", number: "0123456789" });
    expect(await (await z.go("POST", "/bank", { bank: "058", number: "0123456789" })).text()).toContain("Too many tries");
    expect(k.fake.calls.filter((c) => c.endsWith("/resolve")).length).toBeLessThanOrEqual(20);
  });
  test("a bank that shares no name goes to the sender every time", async () => {
    const k = kit(); await k.fund();
    const { body } = await k.send(); const z = await k.claimant(body.id); await z.signIn();
    await z.go("POST", "/bank", { bank: "999", number: "0001112223", sure: "1" }); await k.hooks();
    expect(await k.status(body.id)).toBe("review");
    expect((await k.api("POST", `/sends/${body.id}/confirm`, { holder_name: "Someone" })).status).toBe(409);
    expect((await k.api("POST", `/sends/${body.id}/confirm`, { holder_name: "" })).body.status).toBe("sending");
    expect(await k.status((await k.send()).body.id)).toBe("review");
  });
  test("nobody adds an account without the code", async () => {
    const k = kit(); await k.fund();
    const { body } = await k.send(); const z = await k.claimant(body.id);
    await z.go("POST", "/bank", { bank: "058", number: "0123456789", sure: "1" });
    expect(k.fake.calls.some((c) => /resolve|destinations|accounts/.test(c))).toBe(false);
  });
});
