-- Silos, schema v1. Money is integer kobo, times are epoch ms.
-- The database itself refuses the three mistakes that would lose money: a silo going below zero, a send making a
-- move that is not declared, and the same ledger entry landing twice.

-- ── Ledger ──────────────────────────────────────────────────────────────────
CREATE TABLE accounts (
  code      TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('silo','held','clearing','outside')),
  balance   INTEGER NOT NULL DEFAULT 0,
  sort      INTEGER NOT NULL DEFAULT 0,
  -- 'outside' accounts mirror the world beyond Bachs, so they may be negative. Nothing we hold may be.
  CHECK (kind = 'outside' OR balance >= 0)
) WITHOUT ROWID;
CREATE INDEX accounts_kind ON accounts(kind, sort);

-- One row moves one amount from one account to another, so every entry balances by construction.
CREATE TABLE entries (
  id            INTEGER PRIMARY KEY,
  key           TEXT NOT NULL UNIQUE,
  from_account  TEXT NOT NULL REFERENCES accounts(code),
  to_account    TEXT NOT NULL REFERENCES accounts(code),
  amount        INTEGER NOT NULL CHECK (amount > 0),
  send_id       TEXT REFERENCES sends(id),
  memo          TEXT NOT NULL,
  at            INTEGER NOT NULL,
  CHECK (from_account <> to_account)
);
CREATE INDEX entries_send ON entries(send_id, id) WHERE send_id IS NOT NULL;

CREATE TRIGGER entries_apply AFTER INSERT ON entries BEGIN
  UPDATE accounts SET balance = balance - NEW.amount WHERE code = NEW.from_account;
  UPDATE accounts SET balance = balance + NEW.amount WHERE code = NEW.to_account;
END;
CREATE TRIGGER entries_no_update BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT, 'ledger entries are append-only'); END;
CREATE TRIGGER entries_no_delete BEFORE DELETE ON entries BEGIN SELECT RAISE(ABORT, 'ledger entries are append-only'); END;

INSERT INTO accounts (code, name, kind, sort) VALUES
  ('silo:main','Main','silo',0), ('silo:tax','Tax','silo',1), ('silo:payroll','Payroll','silo',2),
  ('silo:ops','Ops','silo',3), ('silo:profit','Profit','silo',4),
  ('held','Set aside for people','held',0),           -- still in our Bachs balance
  ('transit','On its way to people','clearing',0),    -- in the person's Bachs balance
  ('fees_pending','Payout fees not final','clearing',1),
  ('outside:in','Customers','outside',0), ('outside:out','Paid out','outside',1), ('outside:fees','Bachs fees','outside',2);

CREATE TABLE split_rule (
  silo TEXT PRIMARY KEY REFERENCES accounts(code),
  bps  INTEGER NOT NULL CHECK (bps BETWEEN 0 AND 10000)
) WITHOUT ROWID;
INSERT INTO split_rule VALUES ('silo:tax',1000), ('silo:payroll',4000), ('silo:ops',3000), ('silo:profit',2000);

-- ── Money in ────────────────────────────────────────────────────────────────
CREATE TABLE inflows (
  charge_id   TEXT PRIMARY KEY,
  gross       INTEGER NOT NULL,
  fee         INTEGER NOT NULL,
  payer       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending','split')),  -- pending until Bachs says it is available
  created_at  INTEGER NOT NULL,
  split_at    INTEGER
) WITHOUT ROWID;
CREATE INDEX inflows_status ON inflows(status, created_at);
CREATE TRIGGER inflows_move BEFORE UPDATE OF status ON inflows
WHEN NOT (OLD.status = 'pending' AND NEW.status = 'split') BEGIN SELECT RAISE(ABORT, 'illegal inflow move'); END;

-- ── People ──────────────────────────────────────────────────────────────────
CREATE TABLE people (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE,      -- trimmed, lower case
  name              TEXT NOT NULL,
  username          TEXT UNIQUE,               -- chosen once by its owner, never reassigned
  bachs_account_id  TEXT UNIQUE,
  destination_id    TEXT,
  holder_name       TEXT,                      -- what the receiving institution says, never what someone typed
  account_last4     TEXT,
  confirmed_holder  TEXT,                      -- the holder name the sender has accepted
  created_at        INTEGER NOT NULL
) WITHOUT ROWID;

-- ── Sends ───────────────────────────────────────────────────────────────────
CREATE TABLE sends (
  id                   TEXT PRIMARY KEY,
  client_key           TEXT NOT NULL UNIQUE,
  person_id            TEXT NOT NULL REFERENCES people(id),
  silo                 TEXT NOT NULL REFERENCES accounts(code),
  amount               INTEGER NOT NULL CHECK (amount >= 10000),
  fee                  INTEGER NOT NULL CHECK (fee >= 0),
  typed_name           TEXT NOT NULL,
  note                 TEXT NOT NULL DEFAULT '',
  status               TEXT NOT NULL,
  attempt              INTEGER NOT NULL DEFAULT 1,
  -- The account whose holder's name was checked. Fixed when sending starts, so a later change can't redirect it.
  dest_id              TEXT,
  dest_holder          TEXT,
  dest_last4           TEXT,
  transfer_id          TEXT,
  transfer_started_at  INTEGER,
  payout_id            TEXT,                   -- of the current attempt
  payout_started_at    INTEGER,
  return_started_at    INTEGER,
  last_error           TEXT,
  bank_checks     INTEGER NOT NULL DEFAULT 0, -- account lookups by the person, capped
  tries                INTEGER NOT NULL DEFAULT 0,
  next_at              INTEGER NOT NULL,       -- when the worker should look at it again
  locked_until         INTEGER NOT NULL DEFAULT 0, -- one worker at a time talks to Bachs about a send
  expires_at           INTEGER NOT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX sends_due ON sends(status, next_at);
CREATE INDEX sends_expiry ON sends(status, expires_at);
CREATE INDEX sends_person ON sends(person_id, status);
CREATE INDEX sends_recent ON sends(created_at, id);

-- The send machine. src/machine.ts holds the same list, and a test compares the two.
CREATE TRIGGER people_username_once BEFORE UPDATE OF username ON people
WHEN OLD.username IS NOT NULL BEGIN SELECT RAISE(ABORT, 'username is permanent'); END;

CREATE TABLE send_moves (a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY (a, b)) WITHOUT ROWID;
INSERT INTO send_moves VALUES
  ('waiting','claimed'), ('waiting','cancelled'), ('waiting','expired'),
  ('claimed','review'), ('claimed','sending'), ('claimed','cancelled'), ('claimed','expired'),
  ('review','sending'), ('review','cancelled'), ('review','expired'), ('review','returning'),
  ('sending','paid'), ('sending','failed'),
  ('failed','sending'), ('failed','review'), ('failed','returning'),
  ('returning','returned');

CREATE TRIGGER sends_start BEFORE INSERT ON sends
WHEN NEW.status NOT IN ('waiting','review','sending') BEGIN SELECT RAISE(ABORT, 'illegal send start'); END;
CREATE TRIGGER sends_move BEFORE UPDATE OF status ON sends
WHEN NOT EXISTS (SELECT 1 FROM send_moves WHERE a = OLD.status AND b = NEW.status)
BEGIN SELECT RAISE(ABORT, 'illegal send move'); END;
-- Once money has left our balance, a send can only be paid or pulled back, never simply cancelled.
CREATE TRIGGER sends_need_account BEFORE UPDATE OF status ON sends
WHEN NEW.status = 'sending' AND NEW.dest_id IS NULL BEGIN SELECT RAISE(ABORT, 'sending needs a checked account'); END;
CREATE TRIGGER sends_no_cancel_after_transfer BEFORE UPDATE OF status ON sends
WHEN NEW.status IN ('cancelled','expired') AND OLD.transfer_id IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'illegal send move'); END;

-- Codes are derived from the id with a secret, so this table never holds one.
CREATE TABLE claim_codes (
  id          TEXT PRIMARY KEY,
  send_id     TEXT NOT NULL REFERENCES sends(id),
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
) WITHOUT ROWID;
CREATE INDEX claim_codes_send ON claim_codes(send_id, created_at);

-- ── Email outbox: written in the same batch as the change it announces ───────
CREATE TABLE outbox (
  id          TEXT PRIMARY KEY,
  dedupe_key  TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL,
  send_id     TEXT NOT NULL REFERENCES sends(id),
  ref         TEXT,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','dead')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_at     INTEGER NOT NULL,
  last_error  TEXT,
  created_at  INTEGER NOT NULL,
  sent_at     INTEGER
) WITHOUT ROWID;
CREATE INDEX outbox_due ON outbox(status, next_at);
CREATE INDEX outbox_send ON outbox(send_id);

-- ── Webhooks ────────────────────────────────────────────────────────────────
CREATE TABLE webhook_events (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('received','done','failed')),
  attempts    INTEGER NOT NULL DEFAULT 1,
  claimed_at  INTEGER NOT NULL,
  error       TEXT
) WITHOUT ROWID;
