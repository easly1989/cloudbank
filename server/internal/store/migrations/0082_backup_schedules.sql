-- Scheduled backups (#959): how often CloudBank writes a copy into
-- <data dir>/backups, how many copies it keeps, and how the last run went.
-- The row without a wallet is the whole database's (administrators); every
-- other row is one wallet's JSON backup (its owner). A wallet's row goes with
-- the wallet; its files stay on disk. No revision trigger: only the always-live
-- /backups answers read it (store/revision_test.go).
CREATE TABLE backup_schedules (
    id          INTEGER PRIMARY KEY,
    wallet_id   INTEGER UNIQUE REFERENCES wallets(id) ON DELETE CASCADE,
    frequency   TEXT    NOT NULL DEFAULT 'off' CHECK (frequency IN ('off', 'daily', 'weekly')),
    keep        INTEGER NOT NULL DEFAULT 7 CHECK (keep BETWEEN 1 AND 90),
    -- The last attempt (UTC RFC3339), written before the copy starts, and the
    -- short code of its error (backup/kept.go), empty when it worked.
    last_run_at TEXT    NOT NULL DEFAULT '',
    last_error  TEXT    NOT NULL DEFAULT ''
);

INSERT INTO backup_schedules (wallet_id) VALUES (NULL);
