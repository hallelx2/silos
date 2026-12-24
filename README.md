# Silos

Money that sorts itself. A payment lands, is split into silos (Tax, Payroll, Ops, Profit), and you run it by chatting: `pay @zainab 50k for flyers`. Built on [Bachs](https://bachs.io).

**This is a sandbox project.** It refuses a live Bachs key. It isn't a bank and doesn't hold money. Read Bachs' acceptable use policy and get your own legal advice before using anything like it for real.

    bun install
    bun run dev      # http://localhost:4700  (pretend Bachs, pretend inbox, no keys)
    bun run check    # types, tests, build

`http://localhost:4700/dev` has the controls: make a customer pay, make the banks answer, read the emails.

## What it does

| | |
|---|---|
| **Chat** | Pay one person or many, move money, change the split, ask questions. It only proposes; you approve. Plain rules in `src/chat.ts`, no AI model. |
| **Silos** | A ledger over one Bachs balance. Each payment is split to the kobo. Add your own silos. |
| **Pay people** | By email or @username. A new person proves their email and adds their account on a page Bachs hosts. |
| **Payday** | One approval for everyone. Nobody can be paid twice for one month. |
| **Rules** | Refill a silo when it runs low, or move money every month. Rules never pay anyone outside. |
| **Get paid** | A permanent naira account number, and payment links. |
| **Cards** | A preview. Bachs has no card service (docs read 24 December 2026), so they can't spend. |

## How a payment works

The amount plus ₦50 is set aside in the silo. If the account holder's name matches, the money is transferred to the person's Bachs balance (free) and paid out (₦50). If it doesn't match, you decide. Unclaimed money returns after 7 days.

## What keeps the money right

- `migrations/`: the database refuses overdrafts, undeclared status moves, edited ledger entries and reused usernames.
- `src/sends.ts`: an unanswered Bachs call is looked up before it is repeated, and one worker at a time handles a payment.
- Silos plus money set aside must always equal the Bachs balance. The dev page shows both.

## API

Everything is under `/api`, with `Authorization: Bearer $OWNER_TOKEN` or the cookie from `POST /session`. Amounts are sent as naira strings (`"85000.00"`) and returned as whole kobo.

| | |
|---|---|
| `GET /state` · `GET /week` · `GET /day/:day` | Balances, the split, the last payment; seven days in and out |
| `POST /chat` | `{text, draft}` → what it understood, and a card. Never writes. |
| `GET·POST /sends` · `GET /sends/:id` · `POST /sends/:id/cancel·retry·confirm` | Payments to people |
| `POST /moves` · `PUT /split` · `POST /silos` · `GET /silos/:code/entries` | Silos |
| `GET·PUT /payday` · `POST /payday/people` · `DELETE /payday/people/:id` · `POST /payday/run` | Payday |
| `GET·POST /rules` · `PATCH·DELETE /rules/:id` | Rules |
| `GET·POST /requests` · `POST /requests/:id/cancel` · `GET·POST /account-number` | Getting paid |
| `GET·POST /cards` · `PATCH·DELETE /cards/:id` | Card previews |
| `GET /people` · `GET /people/:username` | People |

Calls that move money take a `key`. Sending the same key again never moves it twice.

## Deploying

Cloudflare Workers with D1. Set the values in `.env.example` as secrets. The Bachs webhook endpoint is `/webhooks/bachs` and must listen with `event_source: all`.

**Not proved yet:** `src/fake-bachs.ts` was written from docs.bachs.io. Nothing here has run against the real sandbox, sent a real email, or been deployed.

## Licence

MIT. The typeface is [Urbanist](https://github.com/coreyhu/Urbanist) (SIL Open Font License, `web/OFL.txt`) with a naira sign added by `scripts/naira_glyph.py`.
