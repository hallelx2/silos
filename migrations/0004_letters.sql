-- Until an email service is connected, emails are kept here for the signed-in owner to read. Sandbox only.
CREATE TABLE letters (
  key     TEXT PRIMARY KEY,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  text    TEXT NOT NULL,
  at      INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX letters_at ON letters(at);
