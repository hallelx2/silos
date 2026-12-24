// The whole app: no framework, no build step. The server owns every rule about money; this draws it and asks.
import { art, icon } from "./art.js";

// ── Small tools ─────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
/** h("div.card", {onclick}, child, …). Text is always text, never markup. */
function h(spec, props, ...kids) {
  const [tag, ...classes] = spec.split(".");
  const el = document.createElement(tag || "div");
  if (classes.length) el.className = classes.join(" ");
  if (props && (typeof props !== "object" || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(3).filter((x) => x != null && x !== false));
  return el;
}
const still = matchMedia("(prefers-reduced-motion:reduce)");
const wide = matchMedia("(min-width:860px)");
const wait = (ms) => new Promise((r) => setTimeout(r, still.matches ? 0 : ms));
const OUT = "cubic-bezier(.23,1,.32,1)";
const group = new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 });
const whole = (k) => group.format(Math.floor(Math.abs(k) / 100));
const cents = (k) => String(Math.abs(k) % 100).padStart(2, "0");
const naira = (k) => `${k < 0 ? "-" : ""}₦${whole(k)}${k % 100 ? `.${cents(k)}` : ""}`;
const short = (k) => { const n = k / 100; return n >= 1e6 ? `${+(n / 1e6).toFixed(1)}m` : n >= 1e3 ? `${+(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k` : String(Math.round(n)); };
const wire = (k) => `${Math.floor(k / 100)}.${cents(k)}`; // the API takes decimal strings
const first = (name) => name.split(" ")[0];
const newKey = () => crypto.randomUUID();
const time = new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" });
const date = new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", timeZone: "Africa/Lagos" });
const nth = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

class Refused extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
async function api(method, path, body) {
  let r;
  try { r = await fetch(`/api${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) }); }
  catch { throw new Refused(0, "OFFLINE", "No connection. Try again."); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) gate();
  if (!r.ok) throw new Refused(r.status, j.error, j.message ?? "Something went wrong. Try again.");
  return j;
}

// ── State ───────────────────────────────────────────────────────────────────
const S = { silos: [], split: [], held: 0, seen: null, tab: "home", open: null, dev: false, sender: "", side: "out", day: null };
const LOOK = [["haze", "ink", "burst"], ["grey", "ink", "lines"], ["violet", "paper", "petals"], ["mint", "ink", "bars"], ["ink", "paper", "facets"]];
const lookAt = (i) => { const [c, on, a] = LOOK[i % LOOK.length]; return { vars: { "--c": `var(--${c})`, "--on": `var(--${on})` }, art: a }; };
const look = (code) => lookAt(Math.max(0, S.silos.findIndex((s) => s.code === code)));
const silo = (code) => S.silos.find((s) => s.code === code) ?? { code, name: "a silo", balance: 0 };
const STATUS = { waiting: "Waiting for them", claimed: "Adding account", review: "Check the name", sending: "Sending", paid: "Paid", failed: "Didn't go through", returning: "Coming back", returned: "Taken back", cancelled: "Taken back", expired: "Not claimed" };
const tone = (s) => (s === "paid" ? "good" : s === "failed" || s === "review" ? "bad" : "");

/** Set a figure at once, or count to it in fixed-width digits so it doesn't shake. */
function figure(el, to, { from, ms = 800, big = false } = {}) {
  const put = (k, cells) => {
    const digits = cells ? [...whole(k)].map((c) => (/\d/.test(c) ? h("span.d", c) : c)) : [whole(k)];
    el.replaceChildren("₦", ...digits, ...(big ? [h("small", `.${cents(k)}`)] : k % 100 ? [h("small", `.${cents(k)}`)] : []));
  };
  cancelAnimationFrame(el._f);
  el.classList.toggle("long", whole(to).length > (big ? 10 : 9)); // long amounts get smaller type
  if (from == null || from === to || still.matches) return put(to);
  const t0 = performance.now();
  const step = (t) => { const p = Math.max(0, Math.min(1, (t - t0) / ms)), e = 1 - (1 - p) ** 3; if (p < 1) { put(Math.round((from + (to - from) * e) / 100) * 100, true); el._f = requestAnimationFrame(step); } else put(to); };
  el._f = requestAnimationFrame(step);
}

// ── Home: folders ───────────────────────────────────────────────────────────
const GAP = 78, TOP = 236;
const view = {}; // the live nodes of Home, kept so balances can move without a redraw
const slope = () => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("class", "slope"); s.setAttribute("viewBox", "0 0 44 25"); s.setAttribute("preserveAspectRatio", "none"); s.innerHTML = '<path d="M0 0c13 0 15 5 21 12.500S32 25 44 25H0z"/>'; return s; };

function drawHome() {
  const total = h("p.sum"), held = h("p.held.quiet");
  const stack = h("div.stack"), detail = h("div.detail", { style: { top: `${TOP}px` } });
  const top = h("div.top", h("h3", "Total"), total, held, h("div.row", h("h3", "My silos"), h("button.link", { onclick: () => talk("Add a silo called ", false) }, "+ New silo")));
  const home = h("div.view.home", top, stack);
  view.home = home; Object.assign(view, { total, held, stack, detail, top, folders: new Map() });
  $("views").append(home);
  layFolders();
}
function layFolders() {
  const { stack, folders } = view;
  folders.clear();
  stack.replaceChildren(...S.silos.map((s, i) => {
    const bal = h("span.bal"), share = h("span.share"), l = lookAt(i);
    const f = h("button.folder", { style: { ...l.vars, "z-index": i * 2 + 2 }, onclick: () => (S.open === s.code ? closeSilo() : openSilo(s.code)) }, h("span.tab"), slope(), h("span.body"), h("span.name", s.name), share, bal, art(l.art));
    folders.set(s.code, { el: f, bal, share, i });
    return f;
  }), view.detail);
  stack.style.minHeight = `${(S.silos.length - 1) * GAP + 118}px`;
  place(); figures();
}
/** Where every folder sits. One opens by rising to the top while the rest drop out of the way. */
function place() {
  const up = view.top.offsetHeight + 4;
  view.home.classList.toggle("open", !!S.open);
  view.home.style.overflow = S.open ? "hidden" : "";
  if (S.open) view.home.scrollTop = 0;
  view.stack.style.transform = S.open ? `translateY(${-up}px)` : "";
  const away = $("views").offsetHeight + up;
  for (const [code, f] of view.folders) {
    f.el.style.transform = `translateY(${!S.open ? f.i * GAP : code === S.open ? 0 : away + f.i * 20}px)`;
    f.el.setAttribute("aria-expanded", code === S.open);
    f.el.inert = !!S.open && code !== S.open;
  }
  view.top.inert = !!S.open; view.detail.inert = !S.open;
  view.detail.style.height = S.open ? `${$("views").offsetHeight - TOP - 6}px` : "0"; view.detail.style.overflowY = "auto";
}
function figures(old) {
  const sum = (list) => list.reduce((n, s) => n + s.balance, 0);
  figure(view.total, sum(S.silos), { from: old && sum(old), big: true });
  view.held.textContent = S.held ? `${naira(S.held)} set aside for people` : "";
  for (const s of S.silos) {
    const f = view.folders.get(s.code), was = old?.find((x) => x.code === s.code);
    if (!f) continue;
    figure(f.bal, s.balance, { from: was?.balance });
    const share = S.split.find((x) => x.silo === s.code)?.bps ?? 0;
    f.share.textContent = share ? `${share / 100}% of payments` : s.code === "silo:main" ? "Where money lands" : "Not in the split";
  }
}
async function openSilo(code) {
  S.open = code; place(); bar();
  const s = silo(code), list = h("div.list");
  view.detail.scrollTop = 0;
  view.detail.replaceChildren(h("div.acts", h("button.btn.main", { onclick: () => talk(`Send  from ${s.name}`, false, 5) }, "Send"), h("button.btn", { onclick: () => talk(`Move money from ${s.name}`) }, "Move"), h("button.btn", { onclick: () => push("cards") }, "Cards")), list);
  const more = async (before) => {
    const r = await api("GET", `/silos/${encodeURIComponent(code)}/entries${before ? `?before=${before}` : ""}`);
    if (S.open !== code) return;
    list.append(...r.entries.map((e) => row({ silo: e.other.startsWith("silo:") ? e.other : code, name: e.memo, sub: date.format(e.at), amount: e.amount, go: e.send_id && (() => push("receipt", e.send_id)) })));
    if (!list.children.length) list.append(h("p.none", `Nothing has moved through ${s.name} yet.`));
    if (r.before) { const b = h("button.link", { onclick: () => { b.remove(); more(r.before); } }, "Show older"); list.append(b); }
  };
  await more().catch((e) => list.replaceChildren(h("p.none", e.message)));
}
function closeSilo() { S.open = null; place(); bar(); }

function row({ silo: code, name, sub, amount, side, go, id }) {
  const l = look(code);
  return h(go ? "button.item" : "div.item", { onclick: go || null, style: l.vars }, h("span.face", art(l.art)), h("b", name), h("span.sub", sub), h("span.amt", amount == null ? "" : amount > 0 ? naira(amount) : naira(amount).replace("-", "− "), side && h("small", { class: tone(id ? side : ""), "data-send": id }, STATUS[side] ?? side)));
}

// ── The moment money lands: one block arrives, is cut by the split, and each piece slips into its folder ──
let falling = false;
async function land(inflow, old) {
  if (S.tab !== "home" || S.open || document.querySelector(".page")) { while (document.querySelector(".page")) pop(); S.open = null; go("home"); }
  falling = true;
  const { stack, top, home } = view;
  home.scrollTop = 0;
  const parts = S.silos.map((s) => ({ code: s.code, amount: inflow.parts.find((p) => p.silo === s.code)?.amount ?? 0 })).filter((p) => p.amount);
  const net = parts.reduce((n, p) => n + p.amount, 0), W = stack.offsetWidth, H = 92;
  const y0 = -top.offsetHeight + 28; // over the total
  let x = 0;
  const strips = parts.map((p) => {
    const w = (W * p.amount) / net, l = look(p.code), f = view.folders.get(p.code);
    const el = h("div.strip", { style: { left: `${x}px`, top: `${y0}px`, width: `${w + 0.6}px`, height: `${H}px`, "z-index": 60, ...l.vars } }, w > 34 && h("b", short(p.amount)));
    x += w;
    return { el, w, x: x - w, f, ...p };
  });
  const label = h("div.lands", { style: { top: `${y0 + 14}px`, "z-index": 61 } }, h("b", `+${naira(net)}`), inflow.payer);
  strips[0].el.style.borderRadius = "18px 0 0 18px"; strips.at(-1).el.style.borderRadius = "0 18px 18px 0";
  stack.append(...strips.map((s) => s.el), label);
  document.querySelector(".mosaic .cell")?.classList.add("hit");
  const run = (el, frames, ms, o = {}) => el.animate(frames, { duration: still.matches ? 1 : ms, easing: OUT, fill: "both", ...o }).finished;
  const above = `translateY(-${H + 90}px)`;
  await Promise.all([...strips.map((s) => s.el), label].map((el) => run(el, [{ transform: above }, { transform: "none" }], 620)));
  await wait(520);
  // The cut: the pieces take their silos' colours and part.
  run(label, [{ opacity: 1 }, { opacity: 0 }], 160);
  for (const s of strips) if (s.el.firstChild) run(s.el.firstChild, [{ opacity: 0 }, { opacity: 1 }], 240, { delay: 160 });
  await Promise.all(strips.map((s, i) => run(s.el, [{ transform: "none", background: "var(--ink)", borderRadius: getComputedStyle(s.el).borderRadius }, { transform: `translateX(${(i - (strips.length - 1) / 2) * 7}px) scaleX(.97)`, background: "var(--c)", borderRadius: "10px" }], 380)));
  await wait(620); // long enough to read the amounts
  for (const s of strips) if (s.el.firstChild) run(s.el.firstChild, [{ opacity: 1 }, { opacity: 0 }], 140);
  figure(view.total, S.silos.reduce((n, s) => n + s.balance, 0), { from: old.reduce((n, s) => n + s.balance, 0), ms: 1500, big: true });
  const cells = [...document.querySelectorAll(".mosaic .cell")];
  await Promise.all(strips.map(async (s, i) => {
    await wait(i * 170);
    s.el.style.zIndex = s.f.i * 2 + 1; // behind its own folder, in front of the one before
    const dx = (i - (strips.length - 1) / 2) * 7, mid = W / 2 - s.x - s.w / 2, y = s.f.i * GAP - y0;
    await run(s.el, [
      { transform: `translateX(${dx}px) scaleX(.97)` },
      { transform: `translate(${mid}px,${y - 74}px) scaleX(${Math.min(1.6, (W * 0.7) / s.w)})`, offset: 0.55 },
      { transform: `translate(${mid}px,${y + 40}px) scaleX(${Math.min(1.6, (W * 0.7) / s.w)})` },
    ], 760, { easing: "cubic-bezier(.45,.05,.3,1)" });
    s.el.remove();
    const base = `translateY(${s.f.i * GAP}px)`;
    if (!still.matches) s.f.el.animate([{ transform: base }, { transform: `translateY(${s.f.i * GAP + 9}px)` }, { transform: base }], { duration: 340, easing: OUT });
    figure(s.f.bal, silo(s.code).balance, { from: old.find((o) => o.code === s.code)?.balance, ms: 700 });
    const cell = cells[S.silos.findIndex((z) => z.code === s.code)];
    if (cell) { cell.classList.remove("hit"); void cell.offsetWidth; cell.classList.add("hit"); }
  }));
  label.remove();
  await wait(750);
  cells.forEach((c) => c.classList.remove("hit"));
  falling = false;
  figures();
}

// ── Week ────────────────────────────────────────────────────────────────────
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayName = (d) => DAYS[(d + 4) % 7]; // day 0 was a Thursday
async function weekView(el) {
  const w = await api("GET", "/week"), items = h("div.list");
  let day = S.day && w.days.some((d) => d.day === S.day) ? S.day : w.today;
  const total = (d) => Object.values(d[S.side]).reduce((a, b) => a + b, 0);
  const show = async () => {
    const box = h("div");
    chart(box, w, day, (d) => { day = S.day = d; show(); });
    el.replaceChildren(h("div.row", h("h3", S.side === "out" ? "Money out" : "Money in"), seg(["out", "Out"], ["in", "In"], S.side, (v) => { S.side = v; show(); })), box, h("h3", day === w.today ? "Today" : `${dayName(day)}, ${date.format((day + 0.5) * 864e5)}`), items);
    const mine = day, side = S.side, r = await api("GET", `/day/${day}`);
    if (mine !== day || side !== S.side) return;
    const list = r[S.side].map((x) => S.side === "out" ? row({ silo: x.silo, name: x.name, sub: x.note, amount: -x.amount, side: x.status, id: x.id, go: () => push("receipt", x.id) }) : row({ silo: "silo:main", name: x.name, sub: time.format(x.at), amount: x.amount }));
    items.replaceChildren(...(list.length ? list : [h("p.none", total(w.days.find((d) => d.day === day)) ? "" : S.side === "out" ? "Nothing went out." : "Nothing came in.")]));
  };
  await show();
}
const seg = (...a) => { const on = a.pop(), now = a.pop(); return h("div.seg", { role: "group" }, a.map(([v, t]) => h("button", { "aria-pressed": String(v === now), onclick: () => on(v) }, t))); };
function chart(box, w, day, pick, side = S.side) {
  const total = (d) => Object.values(d[side]).reduce((a, b) => a + b, 0);
  const max = Math.max(...w.days.map(total), 100_00);
  const unit = 10 ** Math.floor(Math.log10(max / 4)), step = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => s * 4 >= max), top = step * 4;
  box.replaceChildren(
    h("div.chart", { role: "group", "aria-label": side === "out" ? "Money out by day" : "Money in by day" }, [0, 1, 2, 3, 4].map((i) => h("div.grid", { "aria-hidden": "true", style: { top: `calc(34px + (100% - 60px) * ${1 - i / 4})` } }, h("span", short(step * i)))),
      h("div.bars", w.days.map((d) => {
        const t = total(d), on = d.day === day, pct = (t / top) * 100;
        const cut = on ? Object.entries(d[side]).filter(([, n]) => n > 0).map(([c, n]) => h("span", { style: { ...look(c).vars, height: `${(n / t) * 100}%` } })) : [];
        return h("button", { "aria-pressed": String(on), "aria-label": `${dayName(d.day)}, ${naira(t)}`, onclick: () => pick(d.day) }, h("i", { style: { height: `${pct}%` } }, cut), on && h("strong", { style: { bottom: `${pct}%` } }, naira(t)), h("em", dayName(d.day)));
      }))),
    h("div.pills", Object.entries(w.days.find((d) => d.day === day)[side]).filter(([, n]) => n > 0).map(([c, n]) => h("span.pill", { style: look(c).vars }, silo(c).name, " ", h("b", naira(n))))));
}

// ── People ──────────────────────────────────────────────────────────────────
async function peopleView(el) {
  const [{ people }, p] = await Promise.all([api("GET", "/people"), api("GET", "/payday")]);
  const l = look(p.silo);
  el.replaceChildren(
    ...(p.people.length ? [h("div.panel", { style: l.vars }, h("div.row", h("b", "Payday"), h("span", nth(p.day))), h("p.big", naira(p.left ? p.total : p.people.reduce((n, x) => n + x.amount, 0))), h("button.btn.white.wide", { onclick: () => push("payday") }, p.left ? `Review ${p.left} ${p.left === 1 ? "person" : "people"}` : "Everyone is paid"))] : []),
    h("div.row", h("h3", "People"), h("button.link", { onclick: () => talk("Send money") }, "+ New")),
    h("div.list", people.length ? people.map((x, i) => { const k = lookAt(i + 1); return h("button.item", { style: k.vars, onclick: () => talk(`Send  to ${x.username ? `@${x.username}` : x.email}`, false, 5) }, h("span.face", art(k.art)), h("b", x.name), h("span.sub", x.username ? `@${x.username}` : x.email), h("span.amt", x.paid ? naira(x.paid) : "", h("small", x.paid ? "paid so far" : x.ready ? "" : "Waiting for them"))); }) : h("p.none", "Pay someone by email and they'll show up here.")));
}

// ── More ────────────────────────────────────────────────────────────────────
function moreView(el) {
  el.classList.add("more");
  const T = [["split", "Split", 2], ["paid", "Get paid", 3], ["payday", "Payday", 4], ["rules", "Rules", 0], ["receipts", "Payments", 1], ["cards", "Cards", 2]];
  el.replaceChildren(h("div.tiles", T.map(([page, label, i], n) => { const l = lookAt(i); return h("button.tile", { style: l.vars, onclick: () => push(page) }, art(n === 5 ? "chips" : l.art), h("span.label", label)); })));
}

const PAGES = {
  inbox: ["Test emails", async (el) => {
    const { letters } = await api("GET", "/inbox");
    const words = (t) => t.split(/(https?:\/\/\S+)/).map((x, i) => (i % 2 ? h("a", { href: x, target: "_blank", rel: "noopener" }, "Open the link") : x));
    el.replaceChildren(h("p.quiet", { style: { margin: "0 0 8px" } }, letters.length ? "No email service is connected, so emails stop here." : "No emails yet."),
      ...letters.map((m) => h("details.letter", h("summary", h("b", m.subject), h("span.quiet", m.to_addr)), h("p", words(m.text)))));
  }],
  split: ["Split", (el) => {
    let shares = S.silos.map((s) => ({ silo: s.code, bps: S.split.find((x) => x.silo === s.code)?.bps ?? 0 }));
    const was = JSON.stringify(shares), msg = h("p.quiet.save");
    const save = h("button.btn.main.wide.save", { disabled: true, onclick: () => busy(save, async () => { await saveSplit(shares); pop(); }, msg) }, "Save");
    el.append(splitter(shares, Math.max(360, $("views").offsetHeight - 150), (next) => { shares = next; save.disabled = JSON.stringify(next) === was; }), save, msg);
  }],
  rules: ["Rules", async (el) => {
    const { rules } = await api("GET", "/rules");
    const words = (r) => r.kind === "refill" ? `When ${silo(r.to_silo).name} falls below ${naira(r.floor)}, fill it to ${naira(r.target)} from ${silo(r.from_silo).name}.` : `On the ${nth(r.day)} of every month, move ${naira(r.amount)} from ${silo(r.from_silo).name} to ${silo(r.to_silo).name}.`;
    el.replaceChildren(h("div.rule", { style: { border: 0 } }, h("p.sentence", `When a customer pays, split it ${S.silos.map((s) => [s, S.split.find((x) => x.silo === s.code)?.bps]).filter(([, b]) => b).map(([s, b]) => `${b / 100}% ${s.name}`).join(", ")}.`), h("button.link", { onclick: () => push("split") }, "Change")),
      ...rules.map((r) => {
        const sw = h("button.switch", { role: "switch", "aria-checked": String(!!r.active), "aria-label": words(r), onclick: () => busy(sw, async () => { const n = await api("PATCH", `/rules/${r.id}`, { active: !r.active }); r.active = n.active; sw.setAttribute("aria-checked", String(!!n.active)); refresh(); }) });
        const el = h("div.rule", h("div.row", h("p.sentence", words(r)), sw), r.last_error && h("p.bad", r.last_error), h("button.link.quiet", { onclick: () => busy(sw, async () => { await api("DELETE", `/rules/${r.id}`); el.remove(); }) }, "Remove"));
        return el;
      }),
      h("button.btn.main.wide.save", { onclick: () => talk("When Ops falls below 300k, fill it to 600k from Profit", false) }, "New rule"));
  }],
  paid: ["Get paid", async (el) => {
    const [{ account }, { requests }] = await Promise.all([api("GET", "/account-number"), api("GET", "/requests")]);
    el.replaceChildren(accountPanel(account), h("div.row", h("h3", "Requests"), h("button.link", { onclick: () => talk("Request a payment") }, "+ New")), requestList(requests));
  }],
  payday: ["Payday", async (el) => { el.replaceChildren(paydayPanel(await api("GET", "/payday"), true)); }],
  receipts: ["Payments", async (el) => {
    const list = h("div.list");
    el.replaceChildren(list);
    const more = async (before) => {
      const r = await api("GET", `/sends${before ? `?before=${encodeURIComponent(before)}` : ""}`);
      list.append(...r.sends.map(sendRow));
      if (!list.children.length) list.append(h("p.none", "No payments yet."));
      if (r.before) { const b = h("button.link", { onclick: () => { b.remove(); more(r.before); } }, "Show older"); list.append(b); }
    };
    await more();
  }],
  cards: ["Cards", async (el) => {
    const { cards } = await api("GET", "/cards");
    el.replaceChildren(h("p.quiet", { style: { margin: "0 0 14px" } }, "Preview. Bachs has no card service yet, so these can't pay for anything."), ...cards.map(plastic), h("button.btn.main.wide", { onclick: () => talk("Make a 100k ads card", false) }, "New card"));
  }],
  receipt: ["Payment", async (el, id) => {
    const s = await api("GET", `/sends/${encodeURIComponent(id)}`), l = look(s.silo), msg = h("p.bad.save");
    const act = (label, path, body, kind = "") => { const b = h(`button.btn.wide${kind}`, { onclick: () => busy(b, async () => { await api("POST", `/sends/${s.id}/${path}`, body); refresh(); redraw(); }, msg) }, label); return b; };
    const status = h("b", { "data-send": s.id }, STATUS[s.status]);
    const live = ["waiting", "claimed", "review", "failed"].includes(s.status);
    el.replaceChildren(...[h("div.panel", { style: l.vars }, h("div.row", h("span", s.name), status), h("p.big", naira(s.amount)), h("p", s.note)),
      s.status === "review" && h("p.sentence", s.holder_name ? `The account belongs to ${s.holder_name}. Is that ${first(s.name)}?` : `The bank doesn't say whose account ending ${s.account_last4} is. Check with ${first(s.name)} before you pay.`), s.status === "failed" && h("p.bad", s.last_error),
      h("ul.steps", [["From", silo(s.silo).name], ["To", s.username ? `@${s.username}` : s.email], s.account_last4 && ["Account", `${s.holder_name} ••${s.account_last4}`], ["Fee", naira(s.fee)], ["Sent", `${date.format(s.created_at)}, ${time.format(s.created_at)}`]].filter(Boolean).map(([a, b]) => h("li", h("span.quiet", a), h("b", b)))),
      h("div.save", { style: { display: "grid", gap: "8px" } }, s.status === "review" && act(`Yes, pay ${first(s.name)}`, "confirm", { holder_name: s.holder_name ?? "" }, ".main"), s.status === "failed" && act("Try again", "retry", {}, ".main"), live && act("Take it back", "cancel", {})), msg].filter(Boolean));
  }],
};
const sendRow = (s) => row({ silo: s.silo, name: s.name, sub: s.note, amount: -(s.amount + s.fee), side: s.status, id: s.id, go: () => push("receipt", s.id) });
const requestList = (rs) => h("div.list", rs.length ? rs.map((r) => {
  const side = r.status === "paid" ? "Paid" : r.status === "cancelled" ? "Closed" : "Copy link";
  const small = h("small", { class: r.status === "paid" ? "good" : "" }, side);
  return h("button.item", { style: lookAt(r.status === "paid" ? 3 : 1).vars, onclick: () => r.status === "open" && copy(r.url, small) }, h("span.face", art(r.status === "paid" ? "bars" : "lines")), h("b", r.name), h("span.sub", r.note), h("span.amt", naira(r.amount), small));
}) : h("p.none", "Ask a customer for money and it shows up here."));

function accountPanel(a) {
  const box = h("div.panel", { style: lookAt(3).vars }), msg = h("p");
  const fill = (x) => {
    const b = x ? h("button.btn.ink.wide", { onclick: () => copy(`${x.account_number}\n${x.bank_name}\n${x.account_name}`, b) }, "Copy details") : h("button.btn.ink.wide", { onclick: () => busy(b, async () => fill((await api("POST", "/account-number")).account), msg) }, "Get my account number");
    box.replaceChildren(...(x ? [h("b", x.account_name), h("p.big", x.account_number), h("p", x.bank_name)] : [h("p.sentence", "One permanent number customers can pay into.")]), b, msg);
  };
  fill(a);
  return box;
}
function plastic(c) {
  const l = look(c.silo), el = h("div");
  const draw = () => {
    const fr = h("button.btn", { onclick: () => busy(fr, async () => { c = await api("PATCH", `/cards/${c.id}`, { frozen: !c.frozen }); draw(); }) }, c.frozen ? "Unfreeze" : "Freeze");
    const rm = h("button.btn", { onclick: () => busy(rm, async () => { await api("DELETE", `/cards/${c.id}`); el.remove(); }) }, "Remove");
    el.replaceChildren(h(`div.plastic${c.frozen ? ".cold" : ""}`, { style: l.vars }, art(l.art), h("div", h("h3", c.name), h("p", `From ${silo(c.silo).name}`)), h("div", h("b", `${naira(c.monthly_limit)} a month`), h("p", c.frozen ? "Frozen" : "Preview"))), h("div.pair", { style: { "margin-bottom": "22px" } }, fr, rm));
  };
  draw();
  return el;
}
function paydayPanel(p, full) {
  const key = { month: p.month, total: wire(p.total) }, msg = h("p.err");
  const ok = h("button.btn.white.wide", { disabled: !p.left || p.short > 0, onclick: () => busy(ok, async () => { const r = await api("POST", "/payday/run", key); box.replaceWith(paydayPanel(r, full)); refresh(); }, msg) }, p.left ? `Approve ${naira(p.total)}` : "Everyone is paid");
  const rows = p.people.map((x) => h("div.line", h("span", x.name, h("small", x.username ? `@${x.username}` : x.email)), h("span", naira(x.amount), x.status ? h("small", { "data-send": x.send_id }, STATUS[x.status]) : full && h("button.off", { onclick: async (e) => { e.target.disabled = true; box.replaceWith(paydayPanel(await api("DELETE", `/payday/people/${x.person_id}`), full)); } }, "Remove"))));
  const box = folder(p.silo, p.name, p.people.length ? [h("p.big", naira(p.left ? p.total : p.people.reduce((n, x) => n + x.amount, 0))), h("p", `From ${silo(p.silo).name}${p.left ? `, with ${naira(p.fee)} in fees` : ""}`), rows, p.problems?.map((x) => h("p.err", `${x.name}: ${x.message}`)), p.short ? h("p.err", `${silo(p.silo).name} is ${naira(p.short)} short.`) : null, ok, msg] : [h("p.sentence", { style: { margin: "14px 0" } }, "Nobody is on payday yet."), h("button.btn.white.wide", { onclick: () => talk("Pay  every month", false, 4) }, "Add someone")]);
  return box;
}
function folder(code, kind, ...kids) { return h("div.deal", { style: look(code).vars }, h("span.tab"), slope(), h("div.in", h("p.kind", kind), ...kids)); }

/** Blocks as tall as their share. Dragging a line moves share between its two neighbours, so the total can't drift from 100%. */
function splitter(shares, height, changed, small) {
  shares = shares.map((s) => ({ ...s }));
  const MIN = small ? 34 : 42, room = height - MIN * shares.length, el = h(`div.splitter${small ? ".small" : ""}`, { style: { height: `${height}px` } });
  const blocks = shares.map((s) => { const l = look(s.silo); return { b: h("b"), el: h("div.block", { style: l.vars }) }; });
  shares.forEach((s, i) => blocks[i].el.append(h("span", silo(s.silo).name), blocks[i].b));
  const grips = shares.slice(1).map((_, i) => {
    const g = h("div.grip", { tabindex: 0, role: "slider", "aria-orientation": "vertical", "aria-label": `Between ${silo(shares[i].silo).name} and ${silo(shares[i + 1].silo).name}`, "aria-valuemin": 0 });
    const shift = (from, d) => { const both = from[0] + from[1], a = Math.max(0, Math.min(both, Math.round((from[0] + d) / 100) * 100)); if (a !== shares[i].bps) { shares[i].bps = a; shares[i + 1].bps = both - a; draw(); changed(shares.map((s) => ({ ...s }))); } };
    g.addEventListener("pointerdown", (e) => {
      g.setPointerCapture(e.pointerId); e.preventDefault(); g.focus({ preventScroll: true });
      const y = e.clientY, from = [shares[i].bps, shares[i + 1].bps];
      const move = (m) => shift(from, ((m.clientY - y) / room) * 10_000);
      g.addEventListener("pointermove", move);
      const end = () => g.removeEventListener("pointermove", move);
      g.addEventListener("pointerup", end, { once: true }); g.addEventListener("pointercancel", end, { once: true });
    });
    g.addEventListener("keydown", (e) => { const d = { ArrowDown: 100, ArrowUp: -100 }[e.key]; if (d) { e.preventDefault(); shift([shares[i].bps, shares[i + 1].bps], d); } });
    return g;
  });
  const draw = () => shares.forEach((s, i) => { blocks[i].el.style.height = `${MIN + (room * s.bps) / 10_000}px`; blocks[i].b.textContent = `${s.bps / 100}%`; grips[i]?.setAttribute("aria-valuenow", s.bps / 100); grips[i]?.setAttribute("aria-valuemax", (s.bps + shares[i + 1].bps) / 100); });
  blocks.forEach((b, i) => el.append(b.el, ...(grips[i] ? [grips[i]] : [])));
  draw();
  return el;
}
const saveSplit = async (shares) => { await api("PUT", "/split", { shares: shares.filter((s) => s.bps) }); await refresh(); };

async function busy(btn, work, msg) {
  if (btn.disabled) return;
  btn.disabled = true;
  if (msg) msg.textContent = "";
  try { await work(); btn.disabled = false; return true; } catch (e) { btn.disabled = false; if (msg) msg.textContent = e.message; else note(e.message); return false; }
}
async function copy(text, el) {
  const was = el.textContent;
  try { await navigator.clipboard.writeText(text); el.textContent = "Copied"; } catch { el.textContent = "Couldn't copy"; }
  setTimeout(() => { el.textContent = was; }, 1600);
}

// ── Moving between screens ──────────────────────────────────────────────────
const TABS = [["home", "Home", "home"], ["week", "Week", "chart"], ["chat", "Chat", "chat"], ["people", "People", "people"], ["more", "More", "grid"]];
const pages = [];
function bar() {
  const page = pages.at(-1);
  $("title").textContent = page ? PAGES[page.name][0] : S.open ? silo(S.open).name : TABS.find((t) => t[0] === S.tab)[1];
  $("back").hidden = !page && !S.open;
  for (const b of $("dock").children) if (b.dataset.tab === S.tab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
}
const VIEWS = { week: weekView, people: peopleView, more: moreView };
function go(tab) {
  document.body.classList.remove("chatting");
  while (pages.length) pages.pop().el.remove();
  if (tab === "home" && S.tab === "home" && S.open) closeSilo();
  S.tab = tab;
  for (const v of $("views").querySelectorAll(".tabview")) v.remove();
  view.home.hidden = tab !== "home";
  if (tab === "home") place();
  else { const el = h("div.view.tabview"); $("views").append(el); draw(el, VIEWS[tab]); }
  bar();
}
async function draw(el, fn, arg) { try { await fn(el, arg); } catch (e) { el.replaceChildren(h("p.none", e.message), h("button.btn", { onclick: () => draw(el, fn, arg) }, "Try again")); } }
function push(name, arg) {
  document.body.classList.remove("chatting");
  const el = h("div.view.page"); pages.push({ name, arg, el }); $("views").append(el);
  draw(el, PAGES[name][1], arg); bar();
}
function pop() { pages.pop()?.el.remove(); bar(); if (!pages.length && S.tab !== "home") redraw(); }
function redraw() { const p = pages.at(-1); if (p) draw(p.el, PAGES[p.name][1], p.arg); else if (S.tab !== "home") { const el = $("views").querySelector(".tabview"); if (el) draw(el, VIEWS[S.tab]); } }

// ── Chat ────────────────────────────────────────────────────────────────────
let draft = null;
const log = $("log");
const down = () => requestAnimationFrame(() => log.scrollTo({ top: log.scrollHeight, behavior: still.matches ? "auto" : "smooth" }));
function put(el) { log.querySelector(".hello")?.remove(); log.append(el); down(); return el; }
const note = (text) => put(h("p.it", text));
function chips(list) { $("chips").replaceChildren(...(list ?? []).map((t) => h("button.chip", { type: "button", onclick: () => say(t) }, t))); }
function hello() {
  const T = [["Send money", 2], ["Request a payment", 3, "Get paid"], ["Run payday", 4], ["When Ops falls below 300k, fill it to 600k from Profit", 0, "Refill Ops"]];
  log.replaceChildren(h("div.hello", h("p", "What should your money do?"), h("div.tiles", T.map(([t, i, label]) => { const l = lookAt(i); return h("button.tile", { style: l.vars, onclick: () => say(t) }, art(l.art), h("span.label", label ?? t)); }))));
}
/** Open the chat with words ready: sent at once, or left for the owner to finish with the cursor where the gap is. */
function talk(text, now = true, caret) {
  document.body.classList.add("chatting");
  if (now) return say(text);
  const i = $("say"); i.value = text; i.focus();
  const at = caret ?? text.length; i.setSelectionRange(at, at);
}
let asking = false;
async function say(text) {
  text = text.trim();
  if (!text || asking) return;
  asking = true; chips();
  put(h("p.me", text));
  try {
    const r = await api("POST", "/chat", { text, draft });
    draft = r.draft ?? null;
    note(r.say);
    if (r.card) { const c = await CARD[r.card.type](r.card); if (c) put(c); }
    chips(r.chips);
  } catch (e) { note(e.message); chips([text]); }
  asking = false;
  if (wide.matches) $("say").focus();
}

/** A proposal: one button, one key. A retry after a lost answer sends the same key, so nothing happens twice. */
function deal(code, kind, body, label, run, off) {
  const err = h("p.err"), st = h("p.state", { hidden: true });
  const dark = LOOK[Math.max(0, S.silos.findIndex((s) => s.code === code)) % LOOK.length][1] === "paper";
  const b = h(`button.btn.${dark ? "white" : "ink"}`, { disabled: off, onclick: async () => { const ok = await busy(b, async () => { const done = await run(); b.hidden = true; st.hidden = false; st.replaceChildren(...[done].flat()); }, err); err.hidden = ok; down(); refresh(); } }, label);
  return { el: folder(code, kind, ...body, err, b, st), b, err };
}
const line = (a, b, sub) => h("div.line", h("span", a), h("span", b, sub && h("small", sub)));
const CARD = {
  pay(c) {
    const key = newKey(), box = h("div.plain");
    const draw = (code) => {
      const lack = Math.max(0, c.total - silo(code).balance), many = c.rows.length > 1;
      const same = c.rows.every((r) => r.note === c.rows[0].note);
      const picks = h("div.from", { role: "group", "aria-label": "Pay from" }, S.silos.map((s) => h("button", { style: look(s.code).vars, "aria-pressed": String(s.code === code), onclick: () => draw(s.code) }, s.name)));
      const d = deal(code, `From ${silo(code).name}`, [
        h("p.big", naira(c.total - c.fee)),
        ...(many ? c.rows.map((r) => line(r.name, naira(r.amount), same ? r.to : r.note)) : [line("To", c.rows[0].name, c.rows[0].to)]),
        same && line("For", c.rows[0].note), line("Fee", naira(c.fee)), picks,
        lack > 0 && h("p.err", `${silo(code).name} is ${naira(lack)} short.`),
      ], `Approve ${naira(c.total)}`, async () => {
        picks.remove();
        const out = [];
        for (const [i, r] of c.rows.entries()) {
          try { const s = await api("POST", "/sends", { key: `${key}-${i}`, to: r.to, ...(r.to.startsWith("@") ? {} : { name: r.name }), silo: code, amount: wire(r.amount), note: r.note }); out.push(h("button.line", { style: { width: "100%" }, onclick: () => push("receipt", s.id) }, h("span", s.name), h("span", { "data-send": s.id }, STATUS[s.status]))); }
          catch (e) { if (!many || !out.length || e.code === "OFFLINE") throw e; out.push(line(r.name, e.message)); }
        }
        return out;
      }, lack > 0);
      box.replaceChildren(d.el);
    };
    draw(c.silo);
    return box;
  },
  move(c) {
    const key = newKey(), lack = Math.max(0, c.amount - silo(c.from).balance);
    return deal(c.from, `From ${silo(c.from).name}`, [h("p.big", naira(c.amount)), line("To", silo(c.to).name), line("Fee", "Free"), lack > 0 && h("p.err", `${silo(c.from).name} is ${naira(lack)} short.`)], "Move it", async () => { await api("POST", "/moves", { key, from: c.from, to: c.to, amount: wire(c.amount) }); return "Moved"; }, lack > 0).el;
  },
  split(c) {
    let shares = c.shares;
    const b = h("button.btn.main.wide.save", { onclick: () => busy(b, async () => { await saveSplit(shares); b.replaceWith(h("p.good.save", h("b", "Saved. It applies from the next payment."))); }) }, "Save this split");
    b.disabled = JSON.stringify(c.shares) === JSON.stringify(c.was);
    return h("div.plain", splitter(shares, 330, (n) => { shares = n; b.disabled = JSON.stringify(n) === JSON.stringify(c.was); }, true), b);
  },
  take: (c) => h("div.plain", c.sends.map((s) => { const code = "silo:ops"; return deal(code, STATUS[s.status], [h("p.big", naira(s.amount)), line("To", s.name)], "Take it back", async () => { const r = await api("POST", `/sends/${s.id}/cancel`); return STATUS[r.status]; }).el; })),
  request(c) {
    const key = newKey();
    return deal("silo:ops", "Request", [h("p.big", naira(c.amount)), line("From", c.name), line("For", c.note)], "Create the link", async () => { const r = await api("POST", "/requests", { key, name: c.name, amount: wire(c.amount), note: c.note }); const b = h("button.btn.ink", { onclick: () => copy(r.url, b) }, "Copy link"); return [b]; }).el;
  },
  refill: (c) => deal(c.to, "New rule", [h("p.sentence", { style: { margin: "14px 0 4px" } }, `When ${silo(c.to).name} falls below ${naira(c.floor)}, fill it to ${naira(c.target)} from ${silo(c.from).name}.`)], "Turn it on", async () => { await api("POST", "/rules", { kind: "refill", from: c.from, to: c.to, floor: wire(c.floor), target: wire(c.target) }); return "On"; }).el,
  monthly: (c) => deal(c.to, "New rule", [h("p.sentence", { style: { margin: "14px 0 4px" } }, `On the ${nth(c.day)} of every month, move ${naira(c.amount)} from ${silo(c.from).name} to ${silo(c.to).name}.`)], "Turn it on", async () => { await api("POST", "/rules", { kind: "monthly", from: c.from, to: c.to, amount: wire(c.amount), day: c.day }); return "On"; }).el,
  payroll: (c) => deal("silo:payroll", "Payday", [h("p.big", naira(c.amount)), line("To", c.name, c.to), line("When", "Every month")], "Add to payday", async () => { await api("POST", "/payday/people", { to: c.to, ...(c.to.startsWith("@") ? {} : { name: c.name }), amount: wire(c.amount) }); return "Added"; }).el,
  silo: (c) => deal("silo:main", "New silo", [h("p.big", c.name)], "Create it", async () => { await api("POST", "/silos", { name: c.name }); return "Created"; }).el,
  card: (c) => deal(c.silo, "Card preview", [h("p.big", c.name), line("From", silo(c.silo).name), line("Limit", `${naira(c.limit)} a month`)], "Make the preview", async () => { await api("POST", "/cards", { name: c.name, silo: c.silo, limit: wire(c.limit) }); return h("button.link", { onclick: () => push("cards") }, "See your cards"); }).el,
  silos: (c) => { const sum = S.silos.reduce((n, s) => n + s.balance, 0) || 1; return h("div.plain", h("div.mini", S.silos.filter((s) => s.balance || s.code === c.focus).map((s) => h(`div${c.focus && c.focus !== s.code ? ".dim" : ""}`, { style: { ...look(s.code).vars, "--w": s.balance / sum } }, h("span", s.name), h("b", short(s.balance)))))); },
  async week(c) { const w = await api("GET", "/week"), box = h("div.plain"); const pick = (d) => chart(box, w, d, pick, c.side); const best = [...w.days].reverse().find((d) => Object.keys(d[c.side]).length); pick((best ?? w.days[6]).day); return box; },
  async people() { const { people } = await api("GET", "/people"); return h("div.plain", people.slice(0, 6).map((x, i) => { const k = lookAt(i + 1); return h("button.item", { style: k.vars, onclick: () => talk(`Send  to ${x.username ? `@${x.username}` : x.email}`, false, 5) }, h("span.face", art(k.art)), h("b", x.name), h("span.sub", x.username ? `@${x.username}` : x.email), h("span.amt", x.paid ? naira(x.paid) : "")); })); },
  async sends() { return h("div.plain", (await api("GET", "/sends")).sends.slice(0, 6).map(sendRow)); },
  async payday() { return paydayPanel(await api("GET", "/payday"), false); },
  async account() { return h("div.plain", accountPanel((await api("GET", "/account-number")).account)); },
  async requests() { return h("div.plain", requestList((await api("GET", "/requests")).requests.slice(0, 6))); },
  rules: () => { push("rules"); if (!wide.matches) document.body.classList.remove("chatting"); return null; },
};

// ── Keeping up with the server ──────────────────────────────────────────────
let again = 0, soon = 0;
async function refresh() {
  soon = Date.now() + 45_000; // look often for a while after anything happens
  await sync();
}
let syncing = null;
const sync = () => (syncing ??= doSync().finally(() => { syncing = null; }));
async function doSync() {
  clearTimeout(again);
  try {
    if (falling) return;
    const r = await api("GET", "/state"), old = S.silos, fresh = r.last_in && S.seen !== null && r.last_in.id !== S.seen;
    const same = old.length === r.silos.length && old.every((s, i) => s.code === r.silos[i].code);
    Object.assign(S, { silos: r.silos, split: r.split, held: r.set_aside, seen: r.last_in?.id ?? "", sender: r.sender });
    if (!view.home) { drawHome(); hello(); go("home"); }
    else if (!same) layFolders();
    else if (fresh) await land(r.last_in, old);
    else if (old.some((s, i) => s.balance !== r.silos[i].balance)) figures(old); else figures();
    const live = document.querySelectorAll("[data-send]");
    if (live.length) { const by = new Map((await api("GET", "/sends")).sends.map((s) => [s.id, s.status])); for (const el of live) { const s = by.get(el.dataset.send); if (s && el.textContent !== STATUS[s]) { el.textContent = STATUS[s]; if (el.tagName === "SMALL") el.className = tone(s); } } }
  } catch (e) { if (e.status !== 401 && !view.home) gate(e.message); } finally {
    again = setTimeout(sync, document.hidden ? 60_000 : S.dev || Date.now() < soon ? 2_000 : 15_000);
  }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });

function gate(message) {
  clearTimeout(again);
  if (document.querySelector(".gate")) return;
  const key = h("input", { type: "password", "aria-label": "Owner key", placeholder: "Owner key", autocomplete: "current-password", required: true }), msg = h("p.bad", { role: "alert" }, message ?? "");
  const f = h("form.view.page", { onsubmit: async (e) => {
    e.preventDefault(); msg.textContent = "";
    const r = await fetch("/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: key.value }) }).catch(() => null);
    if (r?.ok) { f.remove(); sync(); } else msg.textContent = r ? "That key isn't right." : "No connection. Try again.";
  } }, h("div.gate", h("p.big", "Sign in"), key, h("button.btn.main", "Continue"), msg));
  $("views").append(f);
}

// ── The poster ──────────────────────────────────────────────────────────────
function mosaic() {
  const six = [0, 1, 2, 3, 4, 5].map((i) => { const l = lookAt(i === 5 ? 1 : i); return h("div.cell", { style: i === 5 ? { "--c": "var(--paper)", "--on": "var(--violet)" } : l.vars }, art(i === 5 ? "chips" : l.art)); });
  const b = wide.matches && S.dev ? h("button.btn.white", { onclick: () => busy(b, async () => { const r = await fetch("/dev/pay", { method: "POST" }); if (r.headers.get("content-type")?.includes("json")) window.open((await r.json()).url, "_blank"); else await refresh(); }) }, "A customer pays ₦1,000,000")
    : h("button.btn.white", { onclick: () => { document.body.classList.remove("welcome"); sessionStorage.setItem("seen", "1"); const key = document.querySelector(".gate input"); if (key) key.focus(); else if (wide.matches) push("paid"); } }, wide.matches ? "Get paid" : "Get started");
  $("poster").replaceChildren(h("div.mosaic", six), h("div.words", h("h2", "Money that sorts itself."), b));
}

$("dock").append(...TABS.map(([id, label, i]) => h(`button${id === "chat" ? ".talk" : ""}`, { "data-tab": id, onclick: () => { if (id !== "chat") return go(id); document.body.classList.add("chatting"); if (wide.matches) $("say").focus(); } }, icon(i), label)));
$("back").append(icon("back")); $("chat-back").append(icon("back")); $("composer").querySelector("button").append(icon("send"));
$("back").onclick = () => (pages.length ? pop() : closeSilo());
$("chat-back").onclick = () => document.body.classList.remove("chatting");
$("composer").onsubmit = (e) => { e.preventDefault(); const i = $("say"), t = i.value; if (asking) return; i.value = ""; say(t); };
addEventListener("resize", () => view.home && place());
wide.addEventListener("change", mosaic);
addEventListener("keydown", (e) => { if (e.key === "Escape") { if (pages.length) pop(); else if (S.open) closeSilo(); } });
if (!sessionStorage.getItem("seen")) document.body.classList.add("welcome");
S.dev = /^localhost$/.test(location.hostname) && (await fetch("/dev/ping").then((r) => r.ok && r.text(), () => "")) === "dev";
$("tag").hidden = false; $("tag").onclick = () => push("inbox"); // the engine only accepts sandbox keys
mosaic(); // before sign-in: on a phone the poster holds the only way in
await document.fonts.ready;
sync();
