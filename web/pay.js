// The payment page. A transfer needs nothing from Bachs on screen; card details go into Bachs' own boxes.
const root = document.getElementById("pay"), { id, amount } = root.dataset, form = root.querySelector("form"), email = form.querySelector("#email"), first = form.querySelector(".error");
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const done = () => location.replace(`/pay/${id}?done=1`);
const say = (box, e) => { box.textContent = e?.message ?? "Something went wrong. You haven't been charged. Try again."; };
const busy = async (box, f) => {
  const all = [...root.querySelectorAll("button")]; all.forEach((b) => (b.disabled = true)); box.textContent = "";
  try { await f(); } catch (e) { say(box, e); } finally { all.forEach((b) => (b.disabled = false)); }
};
let co, card, check;

async function open() {
  if (co) return;
  const r = await fetch(`/pay/${id}`, { method: "POST" }), j = await r.json();
  if (!r.ok) throw new Error(j.message);
  if (!window.Bachs) throw new Error("The payment service didn't load. Check your connection and refresh.");
  co = await window.Bachs().initCheckout({
    clientSecret: j.secret,
    appearance: { variables: { colorPrimary: "#7a40ff", colorBackground: "#ffffff", colorText: "#232323", colorTextSecondary: "#5c5c5c", colorDanger: "#b3261e", fontSizeBase: "16px", borderRadius: "14px" } },
  });
  co.on("succeeded", done);
  if (co.status === "succeeded") done();
}

function transfer(info) {
  const msg = el("p", { className: "error" }), copy = el("button", { type: "button", textContent: "Copy account number" });
  msg.setAttribute("role", "alert");
  copy.onclick = async () => { try { await navigator.clipboard.writeText(info.accountNumber); copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy account number"), 1600); } catch { msg.textContent = "Press and hold the number to copy it."; } };
  const row = (a, b) => el("div", { className: "row" }, el("span", { textContent: a }), el("b", { textContent: b }));
  const other = el("button", { type: "button", className: "plain", textContent: "Pay by card" });
  other.onclick = () => busy(msg, async () => {
    if ((await co.cancelPayment()) === false) throw new Error("Your transfer may already be on its way. Wait a moment.");
    await cards();
  });
  const until = new Date(info.expiresAt);
  root.replaceChildren(el("p", { textContent: `Send exactly ${amount} to` }), el("p", { className: "acct", textContent: info.accountNumber }), row("Bank", info.bank), row("Name", info.accountName),
    ...(Number.isNaN(+until) ? [] : [row("Pay before", until.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))]), el("p", { className: "quiet", textContent: "This page updates when it arrives." }), copy, other, msg);
}

async function cards() {
  await co.updatePaymentMethod("card");
  const box = el("div", { id: "card" }), more = el("div", { id: "check" }), msg = el("p", { className: "error" }), pay = el("button", { textContent: `Pay ${amount}` }), other = el("button", { type: "button", className: "plain", textContent: "Pay by transfer" });
  msg.setAttribute("role", "alert");
  const f = el("form", {}, box, more, pay, other, msg);
  root.replaceChildren(f);
  card = co.create("card", { fields: "never" }); check ??= co.create("verification");
  await Promise.all([card.mount(box), check.mount(more)]);
  f.onsubmit = (e) => {
    e.preventDefault();
    void busy(msg, async () => {
      const r = await co.confirm();
      // Bachs' own box explains a decline. Say it short here, so it is never silent and never said twice.
      if (r.error) throw /declined/i.test(r.error.message ?? "") ? new Error("You haven't been charged.") : r.error;
      if (r.paymentIntent?.status === "succeeded") return done();
      const ask = { pin: "Submit PIN", otp: "Submit code", address: "Submit address" }[co.verification?.type];
      if (ask) pay.textContent = ask;
    });
  };
  other.onclick = () => busy(msg, async () => { card.destroy(); check.destroy(); check = null; await byTransfer(); });
}

async function byTransfer() {
  if (!co.instructions) await co.updatePaymentMethod("bank_transfer");
  const r = co.instructions ? {} : await co.confirm();
  if (r.error) throw r.error;
  const info = r.instructions ?? co.instructions;
  if (info?.type !== "bank_transfer") throw new Error("We couldn't get an account number. Try again.");
  transfer(info);
}

form.onsubmit = (e) => {
  e.preventDefault();
  const how = e.submitter?.value ?? "bank_transfer";
  void busy(first, async () => {
    await open();
    if (!co.email) await co.updateEmail(email.value.trim());
    await (how === "card" ? cards() : byTransfer());
  });
};
