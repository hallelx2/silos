# Silos

Money that sorts itself. A payment lands, is split into silos (Tax, Payroll, Ops, Profit), and you run it by chatting: `pay @zainab 50k for flyers`. Built on [Bachs](https://bachs.io).

**This is a sandbox project.** It refuses a live Bachs key. It isn't a bank and doesn't hold money. Read Bachs' acceptable use policy and get your own legal advice before using anything like it for real.

    bun install
    bun run dev      # http://localhost:4700  (pretend Bachs, pretend inbox, no keys)
    bun run sandbox  # the same app on the real Bachs sandbox, with your key in .env
    bun src/server.ts  # the same app as a container would run it, on 0.0.0.0:4700
    bun run check    # types, tests, build

`http://localhost:4700/dev` has the controls: make a customer pay, make the banks answer, read the emails. On the sandbox, Bachs' own command-line tool brings webhooks in over an outgoing connection, so nothing on your laptop is opened to the internet.

## What it does

| | |
|---|---|
| **Chat** | Pay one person or many, move money, change the split, ask questions. It only proposes; you approve. Plain rules in `src/chat.ts`, no AI model. |
| **Silos** | A ledger over one Bachs balance. Each payment is split to the kobo. Add your own silos. |
| **Pay people** | By email or @username. A new person proves their email, picks their bank, sees whose account it is and says yes. No Bachs page. |
| **Payday** | One approval for everyone. Nobody can be paid twice for one month. |
| **Rules** | Refill a silo when it runs low, or move money every month. Rules never pay anyone outside. |
| **Get paid** | A permanent naira account number, and payment links. Customers pay on our own page: transfer details are ours, card details go into Bachs' boxes and never reach this app. |
| **Cards** | A preview. Bachs has no card service (docs read 24 December 2026), so they can't spend. |

## How a payment works

The amount plus ₦50 is set aside in the silo. If the account holder's name matches, the money is transferred to the person's Bachs balance (free) and paid out (₦50). If it doesn't match, you decide. Unclaimed money returns after 7 days.

## What keeps the money right

- `migrations/`: the database refuses overdrafts, undeclared status moves, edited ledger entries and reused usernames.
- `src/sends.ts`: an unanswered Bachs call is looked up before it is repeated, and one worker at a time handles a payment.
- `src/tick.ts`: a webhook can be lost, so every minute the app also asks Bachs about open checkouts and payouts.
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
| `GET /inbox` | Emails, while no email service is connected |

Calls that move money take a `key`. Sending the same key again never moves it twice.

## Docker and Brimble

The image is `ghcr.io/hallelx2/silos:latest`. It listens on `0.0.0.0:$PORT` (default `4700`) and keeps SQLite at `DATABASE_PATH` (default `/data/silos.sqlite`). Mount `/data`. Health check: `GET /health`.

```
docker build -t silos .
docker run --rm -p 4700:4700 -v silos-data:/data ghcr.io/hallelx2/silos:latest
```

Leave `BACHS_API_KEY` unset for the public demo. The container starts a pretend Bachs, plays a sample week into the books, and signs the visitor in. Nothing leaves the box. `/dev` is not served.

Set `BACHS_API_KEY` to a sandbox key (`sk_sandbox_...`) for the real Bachs sandbox. Live keys are refused. Sandbox also needs `APP_URL`, `APP_SECRET`, `OWNER_TOKEN` and `BACHS_WEBHOOK_SECRET`. Sign in with `OWNER_TOKEN`. Optional: `RESEND_API_KEY` and `MAIL_FROM` (otherwise emails stay in the in-app inbox), `SENDER_NAME`, `OWNER_EMAIL`, `OWN_DOMAINS`.

On Brimble, deploy that image as a web service, port `4700`, health `/health`, volume `/data`. `brimble.toml` in this repo is the demo template: it sets `APP_URL` from the service URL and leaves the Bachs key empty. To run the sandbox, add the sandbox variables above and do not rely on the demo auto sign-in.

GitHub Actions builds `linux/amd64` and `linux/arm64` on every pull request, and on `main` pushes `ghcr.io/hallelx2/silos:latest` plus the commit SHA.

## Deploying

Cloudflare Workers, D1 and one Durable Object that acts as the clock. The Worker path is unchanged: `wrangler dev` (Miniflare) for a local Worker, `bun run deploy` for Cloudflare.

    wrangler d1 create silos              # put its id, and your address, in wrangler.jsonc
    bun run deploy
    bun run setup https://silos.<you>.workers.dev

`setup` makes the app's secrets, registers the webhook with the Bachs sandbox and stores everything in the Worker. Sign in with `OWNER_TOKEN` from `.env`. Until you add `RESEND_API_KEY` and `MAIL_FROM`, emails stay in a test inbox in the app.

Don't run `bun run sandbox` and a deployment on the same Bachs account. Each keeps its own books, so neither would match the balance.

## What the real sandbox taught us (24 December 2026)

- `collection.succeeded` sends `settlement_amount` before the fee. The docs show it after. We use the amount paid less the fee.
- `success_url` can't be localhost, even for a checkout on your own page.
- `bachs listen` doesn't forward events about the people you pay. A registered endpoint does, with `event_source: "all"`.
- Payouts took two to three minutes, and a rejected one gives the ₦50 back.

**Not proved yet:** a real email, and anything with real money.

## Licence

MIT. The typeface is [Urbanist](https://github.com/coreyhu/Urbanist) (SIL Open Font License, `web/OFL.txt`) with a naira sign added by `scripts/naira_glyph.py`.
