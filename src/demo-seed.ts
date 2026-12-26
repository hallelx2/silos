/**
 * A week in the life of a small studio, made by calling the app, so the books are as real as the code.
 * Shared by the laptop dev server and the container's zero-config demo.
 */
import type { FakeBachs } from "./fake-bachs";
import type { Email } from "./types";

const DAY = 86_400_000;

export async function seedWeek(o: {
  fake: FakeBachs;
  hooks: () => Promise<unknown>;
  api: (path: string, body?: unknown) => Response | Promise<Response>;
  app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
  inbox: (Email & { at?: number })[];
  setAgo: (ms: number) => void;
}) {
  const { fake, hooks, api, app, inbox, setAgo } = o;
  const at = (days: number) => { setAgo(days * DAY); };
  const paid = async (naira: number, who: string) => { fake.customerPays(naira * 100, who); await hooks(); };
  const send = async (to: string, name: string, naira: number, note: string, silo = "silo:ops") => ((await (await api("/sends", { key: crypto.randomUUID(), to, name, amount: String(naira), note, silo })).json()) as { id: string }).id;
  const claim = async (id: string, email: string, holder: string, number: string, username?: string) => {
    const u = new URL(inbox.find((m) => m.to === email && m.text.includes(id))!.text.match(/http:\S+/)![0]);
    let cookie = "";
    const go = async (path: string, form: Record<string, string> = {}) => {
      const r = await app.request(`${u.pathname}${path}${u.search}`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
      cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return r;
    };
    await go("/code");
    await go("/verify", { code: inbox.find((m) => m.to === email && m.subject === "Your claim code")!.text.match(/^\d{6}$/m)![0] });
    fake.holders.set(number, holder);
    await go("/bank", { bank: "058", number, sure: "1" });
    await hooks();
    if (username) await go("/username", { username });
    fake.settlePayouts(); await hooks();
  };
  fake.holders.set("0123456780", "BOLA AHMED"); // for trying a first payment by hand: any new person named Bola Ahmed, GTBank
  at(8); await paid(4_800_000, "Lagos Lofts"); await paid(3_900_000, "Obi & Sons");
  at(6); await claim(await send("ada@example.com", "Ada Obi", 120_000, "Brand strategy"), "ada@example.com", "ADAEZE ADA OBI", "0123456781", "ada");
  at(5); await paid(850_000, "Palm Studio"); await claim(await send("tunde@example.com", "Tunde Bello", 95_000, "Shop fittings"), "tunde@example.com", "TUNDE BELLO", "0123456782", "tunde");
  at(4); await claim(await send("zainab@example.com", "Zainab Musa", 85_000, "Logo design"), "zainab@example.com", "ZAINAB MUSA", "0123456789", "zainab"); await send("@ada", "Ada Obi", 180_000, "Design retainer", "silo:payroll");
  at(3); await paid(1_200_000, "Kora Foods"); await send("@tunde", "Tunde Bello", 140_000, "Office rent");
  at(2); await send("@zainab", "Zainab Musa", 210_000, "Photo shoot", "silo:profit"); await send("@ada", "Ada Obi", 60_000, "Flyers");
  at(1); await paid(450_000, "Palm Studio"); await send("@tunde", "Tunde Bello", 75_000, "Delivery van"); await send("@zainab", "Zainab Musa", 90_000, "VAT filing", "silo:tax");
  at(0); await send("chioma@example.com", "Chioma Eze", 65_000, "Web copy"); await send("@ada", "Ada Obi", 40_000, "Stickers");
  fake.settlePayouts(); await hooks();
  for (const [to, amount] of [["@ada", 650_000], ["@tunde", 600_000], ["@zainab", 500_000]] as const) await api("/payday/people", { to, amount: String(amount) });
  await api("/rules", { kind: "refill", from: "silo:profit", to: "silo:ops", floor: "300000", target: "600000" });
  await api("/cards", { name: "Ads", silo: "silo:ops", limit: "300000" });
  await api("/cards", { name: "Software", silo: "silo:ops", limit: "150000" });
}
