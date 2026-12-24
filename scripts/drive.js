// Only for a talk: added by scripts/dev.ts when FRAME is set, never deployed. Lets the slide deck around the app press
// its buttons and type into it, and lets the presenter's copy of the screen (/dev/mirror) click on the real one.
(() => {
  const deck = document.documentElement.dataset.deck, bus = new BroadcastChannel("silos-mirror"), $ = (s, d = document) => d.querySelector(s);
  const tell = (m) => parent.postMessage(m, deck);

  // ── The presenter's copy: draws what the real one sends, and sends back clicks and typing ──
  if (location.pathname === "/dev/mirror") {
    let field = null;
    const id = (e) => e.target.closest?.("[data-m]")?.dataset.m;
    const listen = (doc) => {
      doc.addEventListener("pointerdown", (e) => { e.preventDefault(); const t = e.target.closest("[data-m]"); field = t?.matches("input,select") ? t.dataset.m : null; bus.postMessage({ click: id(e) }); window.focus(); }, true);
      doc.addEventListener("click", (e) => e.preventDefault(), true);
      doc.addEventListener("submit", (e) => e.preventDefault(), true);
      doc.addEventListener("wheel", (e) => bus.postMessage({ wheel: id(e), by: e.deltaY }), { passive: true });
      doc.addEventListener("keydown", (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "Escape") field = null;
        if (field && (e.key.length === 1 || e.key === "Backspace" || e.key === "Enter")) { e.preventDefault(); bus.postMessage({ key: e.key, at: field }); if (e.key === "Enter") field = null; }
        else { e.preventDefault(); tell({ key: e.key }); }
      });
    };
    listen(document);
    const still = document.head.appendChild(document.createElement("style")); still.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
    bus.onmessage = ({ data }) => {
      if (!data.html) return;
      document.body.className = data.cls; document.body.innerHTML = data.html;
      for (const e of document.querySelectorAll("[data-st]")) e.scrollTop = +e.dataset.st;
      for (const f of document.querySelectorAll("iframe")) f.onload = () => listen(f.contentDocument);
      if (field) document.querySelector(`[data-m="${field}"]`)?.style.setProperty("outline", "3px solid var(--violet)");
      tell({ size: data.size });
    };
    bus.postMessage({ hello: 1 });
    return;
  }

  // ── The real one: sends its screen ──
  const ids = new WeakMap(), found = new Map(); let n = 0, due = 0;
  const mark = (live, copy) => {
    const a = [live, ...live.querySelectorAll("*")], b = [copy, ...copy.querySelectorAll("*")];
    a.forEach((e, i) => {
      if (!ids.has(e)) { ids.set(e, String(++n)); found.set(String(n), new WeakRef(e)); }
      b[i].setAttribute("data-m", ids.get(e));
      if (e.matches("input")) b[i].setAttribute("value", e.value);
      if (e.matches("select")) [...b[i].options].forEach((o, k) => o.toggleAttribute("selected", k === e.selectedIndex));
      if (e.scrollTop) b[i].setAttribute("data-st", e.scrollTop);
      if (e.matches("iframe") && e.contentDocument?.body) { const d = e.contentDocument, c = d.documentElement.cloneNode(true); mark(d.documentElement, c); b[i].removeAttribute("src"); b[i].setAttribute("srcdoc", "<!doctype html>" + c.outerHTML); }
    });
    return copy;
  };
  const send = () => { due = 0; const c = mark(document.body, document.body.cloneNode(true)); c.querySelectorAll("script").forEach((s) => s.remove()); bus.postMessage({ html: c.innerHTML, cls: document.body.className, size: [innerWidth, innerHeight] }); };
  const soon = () => { due ||= setTimeout(send, 90); };
  const watch = (doc) => { new MutationObserver(soon).observe(doc, { subtree: true, childList: true, attributes: true, characterData: true }); for (const t of ["input", "scroll", "change"]) doc.addEventListener(t, soon, true); };
  addEventListener("resize", soon);
  const set = (el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  bus.onmessage = ({ data }) => {
    if (data.hello) return send();
    const el = found.get(data.click ?? data.at ?? data.wheel)?.deref(); if (!el) return;
    if (data.wheel) { for (let e = el; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 2) { e.scrollTop += data.by; break; } return; }
    if (data.click) { const b = el.closest("button,a,input,select,summary,label") ?? el; b.focus?.({ preventScroll: true }); return b.click?.(); }
    if (data.key === "Enter") el.form?.requestSubmit(); else set(el, data.key === "Backspace" ? el.value.slice(0, -1) : el.value + data.key);
  };

  // ── The commands ──
  let run = 0; // a new command, or Stop, ends the one before it
  const cursor = document.createElement("div");
  cursor.style.cssText = "position:fixed;left:50%;top:60%;width:30px;height:30px;margin:-15px;border-radius:50%;background:#232323;border:3px solid #fff;opacity:0;pointer-events:none;z-index:200;transition:left .55s cubic-bezier(.3,.1,.2,1),top .55s cubic-bezier(.3,.1,.2,1),transform .14s,opacity .3s";
  const phone = document.createElement("iframe"); phone.title = "Bola's phone"; phone.hidden = true;
  phone.style.cssText = "position:fixed;z-index:100;border:0;background:#fff;box-shadow:0 0 0 8px #232323;transition:opacity .3s";
  document.body.append(phone, cursor);
  const script = (mine) => {
    const wait = async (ms) => { await new Promise((r) => setTimeout(r, ms)); if (mine !== run) throw "stopped"; };
    const until = async (f, ms = 12000) => { for (let t = 0; t < ms; t += 80) { const v = await f(); if (v) return v; await wait(80); } throw new Error("The app didn't get there. Press the key again, or 0 to start over."); };
    const by = (text, root = document) => [...root.querySelectorAll("button,a")].filter((b) => b.offsetParent && !b.disabled && b.textContent.trim().startsWith(text)).at(-1);
    const go = async (el) => {
      const f = el.ownerDocument === document ? { left: 0, top: 0 } : phone.getBoundingClientRect();
      el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect();
      cursor.style.opacity = ".75"; cursor.style.left = `${f.left + r.left + r.width / 2}px`; cursor.style.top = `${f.top + r.top + r.height / 2}px`; await wait(650);
    };
    const click = async (el) => { await go(el); cursor.style.transform = "scale(.7)"; await wait(130); cursor.style.transform = ""; el.click(); await wait(250); };
    const type = async (el, text, pace = 55) => { await go(el); el.focus({ preventScroll: true }); set(el, ""); for (const c of text) { set(el, el.value + c); await wait(pace); } await wait(350); };
    const say = async (text, keep) => { if (!keep) hide(); document.body.classList.add("chatting"); await type($("#say"), text); const said = () => $("#log").querySelectorAll(":scope > :not(.hello)").length, had = said(); $("#composer").requestSubmit(); await until(() => said() > had + 1); await wait(500); };
    const tab = async (name) => { document.body.classList.remove("chatting"); hide(); await click($(`[data-tab=${name}]`)); await wait(400); };
    const hide = () => { phone.hidden = true; };
    const bola = "bola@example.com";
    return {
      paid: async () => { await tab("home"); await click(await until(() => by("A customer pays"))); await until(() => $(".lands") || $(".strip")); await until(() => !$(".lands") && !$(".strip")); await wait(600); },
      ask: () => say("pay @zainab 50k for flyers"),
      approve: async () => { await click(await until(() => by("Approve", $("#log")), 3000)); await until(() => /Paid|Waiting/.test($("#log").lastElementChild.innerText) && !/Sending/.test($("#log").lastElementChild.innerText), 15000); },
      payday: async () => { await tab("more"); await click(await until(() => by("Payday", $("#views")))); await until(() => /Ada Obi/.test($("#views").innerText)); await wait(500); },
      team: async () => { if (!/Payday/.test($("#title").textContent)) { await tab("more"); await click(await until(() => by("Payday", $("#views")))); } await click(await until(() => by("Approve", $("#views")), 4000)); await until(() => /Everyone is paid/.test($("#views").innerText)); await wait(600); },
      someone: async () => { await say(`pay ${bola} 50k for shop signs`); await wait(900); if (/full name/.test($("#log").lastElementChild.innerText)) { await say("Bola Ahmed"); await wait(900); } await click(await until(() => by("Approve", $("#log")), 3000)); await until(() => /Waiting/.test($("#log").lastElementChild.innerText)); await wait(400); },
      claim: async () => {
        const mail = async (f) => (await (await fetch("/api/inbox")).json()).letters.find((m) => m.to_addr === bola && f(m));
        const link = (await until(() => mail((m) => /\/claim\//.test(m.text) && !/code/i.test(m.subject)), 9000)).text.match(/http:\S+/)[0];
        const r = $("#poster").getBoundingClientRect(); Object.assign(phone.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, borderRadius: getComputedStyle($("#poster")).borderRadius });
        const d = () => phone.contentDocument, at = (s, ms) => until(() => { const e = d()?.querySelector(s); return e && d().readyState === "complete" && e; }, ms);
        phone.onload = () => { watch(d()); soon(); }; phone.src = link; phone.hidden = false; await at("button"); await wait(1500);
        if (!d().querySelector("#code") && by("Email me", d())) await click(by("Email me", d()));
        await at("#code"); await wait(900);
        const code = (await until(() => mail((m) => m.subject === "Your claim code"))).text.match(/^\d{6}$/m)[0];
        await type(d().querySelector("#code"), code, 130); await click(by("Continue", d()));
        const bank = await at("#bank"); await wait(700); await go(bank); set(bank, "058"); await wait(700);
        await type(d().querySelector("#number"), "0123456780", 90); await click(by("Check the name", d()));
        await until(() => by("Yes, pay me", d())); await wait(1900); await click(by("Yes, pay me", d()));
        await until(() => !by("Yes, pay me", d()) && d().readyState === "complete"); await wait(1200);
        for (let i = 0; i < 12 && !/Paid to/.test(d().body.innerText); i++) { await wait(1500); phone.contentWindow.location.reload(); await wait(700); await until(() => d()?.readyState === "complete" && d().body); }
        await wait(800);
      },
      username: async () => {
        const d = () => phone.contentDocument; if (phone.hidden) throw new Error("Show Bola's phone first."); if (d().querySelector("#u")) { await type(d().querySelector("#u"), "@bola", 160); await wait(500); await click(by("Save username", d())); }
        await until(() => /pay you at @bola/.test(d()?.body?.innerText ?? "")); await wait(500);
      },
      byname: async () => { await say("pay @bola 20k for stickers", true); await wait(1500); await click(await until(() => by("Approve", $("#log")), 3000)); await until(() => /Paid/.test($("#log").lastElementChild.innerText), 20000); },
      balance: () => say("how much is in ops"),
      week: async () => { await tab("week"); await wait(900); },
    };
  };
  const start = async (name) => {
    const mine = ++run; tell({ step: name, state: "doing" });
    try { await script(mine)[name](); tell({ step: name, state: "done" }); }
    catch (e) { if (e !== "stopped") tell({ step: name, state: "failed", why: e.message }); }
    if (mine === run) cursor.style.opacity = "0";
  };
  addEventListener("message", (e) => {
    if (e.origin !== deck) return;
    if (e.data.stop) { run++; cursor.style.opacity = "0"; return tell({ state: "stopped" }); }
    if (e.data.reset) return void fetch("/dev/reset", { method: "POST" }).catch(() => {}).then(() => tell({ state: "restarting" }));
    if (e.data.step) void start(e.data.step);
  });
  addEventListener("keydown", (e) => { if (!e.target.closest("input,select") && !e.ctrlKey && !e.metaKey && !e.altKey && e.isTrusted) tell({ key: e.key }); });
  watch(document); const ready = setInterval(() => { if ($(".folder")) { clearInterval(ready); send(); tell({ ready: 1 }); } }, 150);
})();
