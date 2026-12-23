import { esc } from "./mail";
import { formatNaira } from "./money";
import type { Config, Person, Send } from "./types";

/** Works without JavaScript, on any phone. The look is replaced by the picked design in v0.3; the flow stays. */
const shell = (title: string, inner: string, refresh = false) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ""}<title>${esc(title)}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f3f3f2;color:#111;font:17px/1.45 Geist,-apple-system,"Segoe UI",Roboto,sans-serif}
main{min-height:100dvh;max-width:430px;margin:auto;padding:32px 24px calc(24px + env(safe-area-inset-bottom));display:flex;flex-direction:column}
.from{font-weight:600;margin:0}.sum{font-size:clamp(44px,15vw,64px);line-height:1;font-weight:600;letter-spacing:-.045em;margin:28px 0 12px;font-variant-numeric:tabular-nums}
p{margin:0 0 12px}.quiet{color:#5c5c5c;font-size:15px}form{margin:auto 0 0}form+form{margin-top:4px}
button{width:100%;min-height:56px;border:0;border-radius:999px;background:#111;color:#fff;font-family:inherit;font-size:17px;font-weight:600;cursor:pointer}button.plain{background:none;color:#111}
button:active{opacity:.75}:focus-visible{outline:3px solid #3472eb;outline-offset:3px}label{display:block;font-weight:600;margin-bottom:8px}
input{width:100%;height:68px;border:1.5px solid #8a8a8a;border-radius:18px;background:#fff;text-align:center;font:600 30px/1 ui-monospace,Menlo,monospace;letter-spacing:.25em;margin-bottom:12px;color:#111}
input.name{font-family:inherit;font-size:24px;letter-spacing:0}input::placeholder{color:#8a8a8a;font-weight:500}.sum i{font-style:normal;margin-right:.06em}.error{color:#b3261e;font-weight:600}</style></head><body><main>${inner}</main></body></html>`;

export const messagePage = (from: string, message: string) => shell(from, `<p class="from">${esc(from)}</p><p style="margin-top:28px;font-size:22px">${esc(message)}</p>`);

export function claimPage(v: { cfg: Config; send: Send; person: Person | null; signedIn: boolean; action: (path: string) => string; codeSent?: boolean; error?: string }) {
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
  switch (s.status) {
    case "claimed": return shell(title, `${head}<p>Where should we pay it?</p>${error}${form("/bank", `<p class="quiet">Bachs, our payment provider, will ask for your account number. It never needs your PIN or password.</p><button>Add your account</button>`)}`);
    case "failed": return shell(title, `${head}<p>The payment to your account${account} was rejected. Your money is safe.</p>${error}${form("/bank", `<button>Add your account again</button>`)}`);
    case "review": return shell(title, `${head}<p>${esc(from)} is checking the name on your account${account}. We'll email you when it's paid.</p>${form("/bank", `<button class="plain">Use a different account</button>`)}`);
    case "paid": return shell(title, `${head}<p>Paid to your account${account}.</p><p class="quiet">Reference ${esc(s.id)}</p>${error}${username}`);
    default: return shell(title, `${head}<p>On its way to your account${account}. We'll email you when it lands.</p>${error}${username}`, !!p?.username);
  }
}
