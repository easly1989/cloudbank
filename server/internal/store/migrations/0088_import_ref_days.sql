-- The bank's own day for an import ref whose transaction was reconciled when the
-- bank row matched it, and so keeps its own date. Enable Banking can give a
-- movement another ref, and the sync then looks for it by amount and day.
--
-- Kept by ref and not on the transaction: when a merge or its undo gives the ref
-- to another row, the day is right there too, and never for another ref. No line
-- here means the transaction's own date is the bank's, as for every row before.
CREATE TABLE import_ref_days (
    account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    import_ref TEXT    NOT NULL,
    day        TEXT    NOT NULL,
    PRIMARY KEY (account_id, import_ref)
);

CREATE INDEX idx_import_ref_days_day ON import_ref_days (account_id, day);
