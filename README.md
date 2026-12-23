# Silos

A startup's money, divided into silos, with payments to people by email or @username. Built on Bachs. Sandbox only: the app refuses a live key.

    bun install
    bun run dev      # http://localhost:4700/dev  (pretend Bachs, pretend inbox, no keys)
    bun run check    # types, tests, build

**How a payment works.** The amount plus ₦50 is set aside in the silo. The person gets an email, proves it with a code, and adds an account on a page Bachs hosts. If the account holder's name matches, the money is transferred to their Bachs balance (free) and paid out (₦50). If it doesn't match, the sender decides. Unclaimed money returns after 7 days. Someone who has claimed once is paid directly, by email or @username.

**What keeps the money right**

- `migrations/0001_init.sql`: the database refuses overdrafts, undeclared status moves, edited ledger entries and reused usernames.
- `src/sends.ts`: an unanswered Bachs call is looked up before it is repeated, and one worker at a time handles a payment.
- Silos plus money set aside must always equal the Bachs balance. The dev page shows both.

**Not proved yet.** `src/fake-bachs.ts` was written from docs.bachs.io on 2026-12-23. Nothing here has run against the real sandbox.

Deploying needs these secrets: `APP_URL APP_SECRET OWNER_TOKEN OWNER_EMAIL OWN_DOMAINS SENDER_NAME BACHS_API_KEY BACHS_WEBHOOK_SECRET RESEND_API_KEY MAIL_FROM`. The Bachs webhook endpoint must listen with `event_source: all`.
