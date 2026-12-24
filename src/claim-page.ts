import { esc } from "./mail";
import { formatNaira } from "./money";
import type { Bank } from "./bachs";
import type { Found } from "./sends";
import type { Config, Person, Send } from "./types";

const ART = `<svg class="art" viewBox="0 0 390 98" aria-hidden="true"><path fill="#232323" d="M0 0h390v98H0z"/><path fill="#7a40ff" d="M0 0h98v98A98 98 0 0 1 0 0zM97.500 0h98v98a98 98 0 0 1-98-98z"/><path fill="#abe39d" d="M195 0h98v98h-98z"/><path stroke="#232323" stroke-width="2" fill="none" d="M209 14h70v70h-70zM244 14v70M209 49h70M209 49l35-35M244 49l35-35M209 84l35-35M244 84l35-35"/><path fill="#7a40ff" d="M293 0h27l24 98h-27zM363 0h27v98h-3z"/><path fill="#fff" d="M345 0h27l-28 98h-27z"/></svg>`;

/** Works without JavaScript, on any phone. Same palette and type as the app; the font falls back if it is blocked. */
export const shell = (title: string, inner: string, refresh = false) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ""}<title>${esc(title)}</title><style>
*{box-sizing:border-box}@font-face{font-family:Urbanist;src:url(/urbanist-naira.woff2) format("woff2");font-weight:100 900}body{margin:0;background:#afa6d1;color:#232323;font:500 18px/1.4 Urbanist,-apple-system,"Segoe UI",Roboto,sans-serif}
main{background:#fff;min-height:100dvh;max-width:430px;margin:auto;padding:0 24px calc(24px + env(safe-area-inset-bottom));display:flex;flex-direction:column}
.art{display:block;width:calc(100% + 48px);margin:0 -24px 28px}.from{font-weight:700;margin:0}.sum{font-size:clamp(44px,15vw,64px);line-height:1;font-weight:800;letter-spacing:-.03em;margin:20px 0 12px;font-variant-numeric:tabular-nums}
p{margin:0 0 12px}.quiet{color:#5c5c5c;font-size:15px}form{margin:auto 0 0}form+form{margin-top:4px}
button{width:100%;min-height:56px;border:0;border-radius:16px;background:#7a40ff;color:#fff;font-family:inherit;font-size:17px;font-weight:600;cursor:pointer}button.plain{background:none;color:#232323}
button:active{opacity:.75}:focus-visible{outline:3px solid #232323;outline-offset:3px}label{display:block;font-weight:600;margin-bottom:8px}
input{width:100%;height:68px;border:1.5px solid #8a8a8a;border-radius:18px;background:#fff;text-align:center;font:600 30px/1 ui-monospace,Menlo,monospace;letter-spacing:.25em;margin-bottom:12px;color:#111}
input.name{font-family:inherit;font-size:24px;letter-spacing:0}input::placeholder{color:#8a8a8a;font-weight:500}.sum i{font-style:normal;margin-right:.06em}select{width:100%;height:60px;border:1.5px solid #8a8a8a;border-radius:18px;background:#fff;padding:0 16px;font:600 18px/1.2 Urbanist,sans-serif;color:#111;margin-bottom:16px}.holder{font-size:26px;line-height:1.15;font-weight:700;margin:4px 0 8px}.after{margin:12px 0 0;text-align:center}summary{padding:12px 0;font-weight:600;cursor:pointer}details{margin-top:auto}a{color:inherit}.row{display:flex;justify-content:space-between;gap:16px;padding:14px 0;border-top:1px solid #dbdbdb}.row b{text-align:right}.acct{font-size:38px;font-weight:800;letter-spacing:.01em;line-height:1.1;margin:4px 0 16px;font-variant-numeric:tabular-nums}#pay{margin-top:auto;padding-top:20px}#card{min-height:120px;margin-bottom:12px}button:disabled{opacity:.6}.error:empty{display:none}.error{color:#b3261e;font-weight:600}</style></head><body><main>${ART}${inner}</main></body></html>`;

export const messagePage = (from: string, message: string) => shell(from, `<p class="from">${esc(from)}</p><p style="margin-top:28px;font-size:22px">${esc(message)}</p>`);

export function claimPage(v: { cfg: Config; send: Send; person: Person | null; signedIn: boolean; action: (path: string) => string; codeSent?: boolean; error?: string; banks?: Bank[]; found?: Found; typed?: { bank: string; number: string } }) {
  const { send: s, person: p } = v;
  const from = v.cfg.senderName;
  const head = `<p class="from">${esc(from)}</p><p class="sum"><i>₦</i>${esc(formatNaira(s.amount).slice(1))}</p>`;
  const form = (path: string, inner: string) => `<form method="post" action="${esc(v.action(path))}">${inner}</form>`;
  const title = `${formatNaira(s.amount)} from ${from}`;
  const error = v.error ? `<p class="error" role="alert">${esc(v.error)}</p>` : "";

  if (["cancelled", "returned", "returning"].includes(s.status)) return shell(title, `${head}<p>${esc(from)} cancelled this payment. You don't need to do anything.</p>`);
  if (s.status === "expired") return shell(title, `${head}<p>This wasn't claimed in time, so it went back to ${esc(from)}. Ask them to send it again.</p>`);

  if (!v.signedIn) {
    if (!v.codeSent) return shell(title, `${head}<p>${s.note ? `For ${esc(s.note)}` : `Sent to you by ${esc(from)}`}</p>${error}${form("/code", `<p class="quiet">We'll email you a code to check it's you.</p><button>Email me a code</button>`)}`);
    return shell(title, `${head}<p>We emailed you a 6-digit code.</p>${error}
      ${form("/verify", `<label for="code">Code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required autofocus><button>Continue</button>`)}
      ${form("/code", `<button class="plain">Send a new code</button>`)}`);
  }
  const account = p && (s.dest_last4 ?? p.account_last4) ? ` ending ${esc((s.status === "review" ? p.account_last4 : s.dest_last4 ?? p.account_last4)!)}` : "";
  // Offered while they wait and after they're paid, never in the way of the money.
  const username = p?.username ? `<p class="quiet">Next time, people can pay you at <b>@${esc(p.username)}</b>.</p>`
    : form("/username", `<label for="u">Pick a username</label><p class="quiet">People can then pay you with just your username. Use 3 to 20 letters or numbers. You can't change it later.</p><input class="name" id="u" name="username" autocapitalize="none" autocomplete="off" spellcheck="false" maxlength="21" placeholder="@name" required><button>Save username</button>`);
  const open = ["claimed", "failed", "review"].includes(s.status);
  if (open && v.found) {
    const f = v.found, keep = `<input type="hidden" name="bank" value="${esc(f.bank)}"><input type="hidden" name="number" value="${esc(f.number)}">`;
    return shell(title, `${head}<p>Is this your account?</p><p class="holder">${esc(f.holder ?? "This bank doesn't share names")}</p><p>${esc(f.bankName)}, ${esc(f.number)}</p>${form("/bank", `${keep}<button name="sure" value="1">Yes, pay me here</button>`)}<form method="get" action="${esc(v.action(""))}"><input type="hidden" name="t" value="${esc(new URLSearchParams(v.action("").split("?")[1]).get("t") ?? "")}"><button class="plain">No, change it</button></form>`);
  }
  const bank = (label: string) => form("/bank", `<label for="bank">Your bank</label><select id="bank" name="bank" required><option value="">Choose</option>${(v.banks ?? []).map((b) => `<option value="${esc(b.code)}"${v.typed?.bank === b.code ? " selected" : ""}>${esc(b.name)}</option>`).join("")}</select>
    <label for="number">Account number</label><input id="number" name="number" inputmode="numeric" autocomplete="off" maxlength="10" pattern="[0-9]{10}" value="${esc(v.typed?.number ?? "")}" required><button>${label}</button><p class="quiet after">We never ask for your PIN, password or BVN.</p>`);
  switch (s.status) {
    case "claimed": return shell(title, `${head}<p>Where should we pay it?</p>${error}${bank("Check the name")}`);
    case "failed": return shell(title, `${head}<p>The payment to your account${account} was rejected. Your money is safe.</p>${error}${bank("Check the name")}`);
    case "review": return shell(title, `${head}<p>${esc(from)} is checking the name on your account${account}. We'll email you when it's paid.</p>${error}<details${v.error ? " open" : ""}><summary>Use a different account</summary>${bank("Check the name")}</details>`);
    case "paid": return shell(title, `${head}<p>Paid to your account${account}.</p><p class="quiet">Reference ${esc(s.id)}</p>${error}${username}`);
    default: return shell(title, `${head}<p>On its way to your account${account}. We'll email you when it lands.</p>${error}${username}`, !!p?.username);
  }
}
