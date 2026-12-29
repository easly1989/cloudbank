-- An Enable Banking connection can import booked movements as cleared, for the
-- person to reconcile. The status then no longer says whether the bank has
-- booked a movement, so the ones still pending are listed here by their ref. No
-- line means booked, or not known: nothing is then settled or matched as pending.
ALTER TABLE bank_connections ADD COLUMN booked_as_cleared INTEGER NOT NULL DEFAULT 0;

CREATE TABLE pending_import_refs (
    account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    import_ref TEXT    NOT NULL,
    PRIMARY KEY (account_id, import_ref)
);

-- Until now the status said it: what is not reconciled settles as before, and a
-- day kept as not booked (0089) stays so.
INSERT INTO pending_import_refs (account_id, import_ref)
SELECT t.account_id, t.import_ref FROM transactions t
WHERE t.import_ref LIKE 'enablebanking:%' AND (t.status < 2 OR EXISTS (
    SELECT 1 FROM import_ref_days d
    WHERE d.account_id = t.account_id AND d.import_ref = t.import_ref AND d.booked = 0))
UNION
SELECT m.account_id, m.import_ref FROM merged_import_refs m
JOIN transactions t ON t.id = m.transaction_id
WHERE m.import_ref LIKE 'enablebanking:%' AND t.status < 2;
