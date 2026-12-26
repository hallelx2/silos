import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeBachs } from "../src/fake-bachs";
import { readConfig, startServer } from "../src/server";

const dirs: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => { for (const s of stops.splice(0)) s(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const tmp = () => { const d = mkdtempSync(join(tmpdir(), "silos-")); dirs.push(d); return d; };

async function boot(env: Record<string, string | undefined>) {
  const started = await startServer({ env: { PORT: "0", HOST: "127.0.0.1", EMPTY: "1", ...env } });
  stops.push(started.stop);
  return started;
}

describe("container config", () => {
  test("demo is the default, and a live Bachs key is refused", () => {
    expect(readConfig({}).mode).toBe("demo");
    expect(readConfig({ BACHS_API_KEY: "" }).mode).toBe("demo");
    expect(() => readConfig({ BACHS_API_KEY: "sk_live_not_allowed" })).toThrow(/sandbox key/);
  });
  test("sandbox needs the owner secrets and a public URL", () => {
    const base = { BACHS_API_KEY: "sk_sandbox_ok_for_config_check", OWNER_TOKEN: "owner-token-for-tests-0123456789", APP_SECRET: "0123456789abcdef0123456789abcdef", BACHS_WEBHOOK_SECRET: "whsec_test_0123456789" };
    expect(() => readConfig(base)).toThrow(/APP_URL/);
    expect(readConfig({ ...base, APP_URL: "https://silos.example" }).mode).toBe("sandbox");
    expect(() => readConfig({ ...base, APP_URL: "https://silos.example", OWNER_TOKEN: "short" })).toThrow(/OWNER_TOKEN/);
  });
});

describe("demo server", () => {
  test("health, static assets with CSP, auto sign-in, and the API", async () => {
    const dir = tmp();
    const s = await boot({ DATABASE_PATH: join(dir, "silos.sqlite"), DATA_DIR: dir, APP_URL: "http://silos.demo" });
    const origin = `http://127.0.0.1:${s.port}`;
    const health = await fetch(`${origin}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, mode: "demo" });

    const page = await fetch(`${origin}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await page.text()).toContain("Silos");
    const cookie = page.headers.get("set-cookie");
    expect(cookie).toContain("silos_owner=");

    const js = await fetch(`${origin}/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");

    const denied = await fetch(`${origin}/api/state`);
    expect(denied.status).toBe(401);
    const state = await fetch(`${origin}/api/state`, { headers: { cookie: cookie!.split(";")[0]! } });
    expect(state.status).toBe(200);
    const body = await state.json() as { sender: string; silos: { code: string }[] };
    expect(body.sender).toBe("Northwind Labs");
    expect(body.silos.some((x) => x.code === "silo:ops")).toBe(true);

    expect((await fetch(`${origin}/dev`)).status).toBe(404);
    expect((await fetch(`${origin}/dev/ping`)).status).toBe(404);
  });

  test("SQLite and the pretend Bachs survive a restart", async () => {
    const dir = tmp();
    const env = { DATABASE_PATH: join(dir, "silos.sqlite"), DATA_DIR: dir, APP_URL: "http://silos.demo", EMPTY: undefined as string | undefined };
    const first = await startServer({ env: { PORT: "0", HOST: "127.0.0.1", ...env, EMPTY: "0" } });
    stops.push(first.stop);
    const origin = `http://127.0.0.1:${first.port}`;
    const token = first.cfg.ownerToken;
    const before = await (await fetch(`${origin}/api/state`, { headers: { authorization: `Bearer ${token}` } })).json() as { silos: { code: string; balance: number }[] };
    expect(before.silos.find((s) => s.code === "silo:ops")!.balance).toBeGreaterThan(0);
    first.stop();
    stops.pop();

    const second = await startServer({ env: { PORT: "0", HOST: "127.0.0.1", DATABASE_PATH: join(dir, "silos.sqlite"), DATA_DIR: dir, APP_URL: "http://silos.demo" } });
    stops.push(second.stop);
    const after = await (await fetch(`http://127.0.0.1:${second.port}/api/state`, { headers: { authorization: `Bearer ${second.cfg.ownerToken}` } })).json() as { silos: { code: string; balance: number }[] };
    expect(after.silos.find((s) => s.code === "silo:ops")!.balance).toBe(before.silos.find((s) => s.code === "silo:ops")!.balance);
    expect(second.cfg.ownerToken).toBe(token);
  });
});

test("FakeBachs snapshot restores balances and holders", () => {
  const a = new FakeBachs({ webhookSecret: "whsec_test_0123456789", now: Date.now });
  a.platform = 12345;
  a.holders.set("0123456780", "BOLA AHMED");
  a.customerPays(100_000, "Kora");
  const b = new FakeBachs({ webhookSecret: "whsec_test_0123456789", now: Date.now });
  b.restore(JSON.parse(JSON.stringify(a.snapshot())));
  expect(b.platform).toBe(a.platform);
  expect(b.holders.get("0123456780")).toBe("BOLA AHMED");
  expect(b.events.length).toBe(a.events.length);
});
