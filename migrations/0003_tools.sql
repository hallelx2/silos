-- Payment requests, money rules, payday and cards.

CREATE INDEX entries_from ON entries(from_account, id);
CREATE INDEX entries_to ON entries(to_account, id);

-- ── Payment requests: a link a customer pays ────────────────────────────────
CREATE TABLE requests (
  id            TEXT PRIMARY KEY,
  client_key    TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  amount        INTEGER NOT NULL CHECK (amount >= 10000),
  note          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled')),
  charge_id     TEXT,
  checkout_n    INTEGER NOT NULL DEFAULT 0,  -- a Bachs checkout lasts a day at most, so one request may need several
  checkout_id   TEXT,
  checkout_secret TEXT,                       -- lets a browser pay this one checkout, nothing else
  checkout_until INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  paid_at       INTEGER
) WITHOUT ROWID;
CREATE INDEX requests_recent ON requests(created_at, id);
-- cancelled → paid is real: the customer may have had the checkout open already, and the money did arrive.
CREATE TRIGGER requests_move BEFORE UPDATE OF status ON requests
WHEN NOT ((OLD.status = 'open' AND NEW.status IN ('paid','cancelled')) OR (OLD.status = 'cancelled' AND NEW.status = 'paid'))
BEGIN SELECT RAISE(ABORT, 'illegal request move'); END;

-- ── Rules ───────────────────────────────────────────────────────────────────
CREATE TABLE rules (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('refill','monthly')),
  from_silo   TEXT NOT NULL REFERENCES accounts(code),
  to_silo     TEXT NOT NULL REFERENCES accounts(code),
  floor       INTEGER,   -- refill: act when to_silo is below this
  target      INTEGER,   -- refill: bring it up to this
  amount      INTEGER,   -- monthly
  day         INTEGER,   -- monthly, 1 to 28
  next_at     INTEGER,   -- monthly
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  fired       INTEGER NOT NULL DEFAULT 0, -- part of the ledger key, so two workers can't act on the same reading twice
  last_error  TEXT,
  created_at  INTEGER NOT NULL,
  CHECK (from_silo <> to_silo),
  CHECK ((kind = 'refill' AND floor > 0 AND target >= floor) OR (kind = 'monthly' AND amount > 0 AND day BETWEEN 1 AND 28 AND next_at IS NOT NULL))
) WITHOUT ROWID;
CREATE UNIQUE INDEX rules_one_refill ON rules(to_silo) WHERE kind = 'refill';

-- ── Payday ──────────────────────────────────────────────────────────────────
CREATE TABLE payroll (
  person_id  TEXT PRIMARY KEY REFERENCES people(id),
  amount     INTEGER NOT NULL CHECK (amount >= 10000)
) WITHOUT ROWID;
CREATE TABLE payroll_settings (one INTEGER PRIMARY KEY CHECK (one = 1), day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 28), silo TEXT NOT NULL REFERENCES accounts(code));
INSERT INTO payroll_settings VALUES (1, 25, 'silo:payroll');

-- ── Cards: a preview. Bachs has no card service (docs read 2026-12-24), so these can't spend. ──
CREATE TABLE cards (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  silo        TEXT NOT NULL REFERENCES accounts(code),
  monthly_limit INTEGER NOT NULL CHECK (monthly_limit > 0),
  frozen      INTEGER NOT NULL DEFAULT 0 CHECK (frozen IN (0,1)),
  created_at  INTEGER NOT NULL
) WITHOUT ROWID;
