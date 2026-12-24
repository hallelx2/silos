-- The week view reads the ledger by time, and Home reads the newest payment that was split.
CREATE INDEX entries_at ON entries(at);
CREATE INDEX inflows_split ON inflows(split_at) WHERE split_at IS NOT NULL;
