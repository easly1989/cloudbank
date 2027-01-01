-- name: UpsertEBankingConfig :exec
INSERT INTO bank_ebanking_config (wallet_id, app_id, private_key, environment)
VALUES (?, ?, ?, ?)
ON CONFLICT (wallet_id) DO UPDATE SET
    app_id = excluded.app_id,
    private_key = excluded.private_key,
    environment = excluded.environment,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

-- name: GetEBankingConfig :one
SELECT * FROM bank_ebanking_config WHERE wallet_id = ? LIMIT 1;

-- name: DeleteEBankingConfig :execrows
DELETE FROM bank_ebanking_config WHERE wallet_id = ?;

-- name: InsertEBankingAuth :exec
INSERT INTO bank_ebanking_auth (state, wallet_id, aspsp_name, aspsp_country, name, redirect_url, connection_id)
VALUES (?, ?, ?, ?, ?, ?, ?);

-- name: GetEBankingAuth :one
SELECT * FROM bank_ebanking_auth WHERE state = ? LIMIT 1;

-- name: DeleteEBankingAuth :exec
DELETE FROM bank_ebanking_auth WHERE state = ?;

-- name: DeleteStaleEBankingAuth :exec
DELETE FROM bank_ebanking_auth
WHERE wallet_id = ? AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour');

-- name: InsertEBankingConnection :one
INSERT INTO bank_connections (wallet_id, provider, access_url, name, aspsp_name, aspsp_country, valid_until, accounts_json)
VALUES (?, 'enablebanking', ?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: RefreshEBankingConnectionSession :one
UPDATE bank_connections
SET access_url = ?, valid_until = ?, accounts_json = ?
WHERE id = ? AND wallet_id = ? AND provider = 'enablebanking'
RETURNING *;

-- name: UpdateEBankingAccounts :exec
-- Persist the stored account list (used to cache balances so the accounts page
-- does not re-fetch them from the provider on every open).
UPDATE bank_connections
SET accounts_json = ?
WHERE id = ? AND provider = 'enablebanking';

-- name: FindEBRekeyCandidates :many
-- Enable Banking rows of an account that a booked transaction coming back
-- under a new entry_reference may be (#916): the same signed amount, dated on
-- its booking or value date, no earlier than the fetched window. The day is the
-- bank's where one is kept, the row's date otherwise. A row with a kept day also
-- comes by its own date, marked by_own_date, while that day is in the window or
-- is one of a pending movement: the kept day can be out of date, and the row's
-- own the bank's. Two halves, so that each has an index. The + and CROSS JOIN
-- keep SQLite on it: it would rather walk the whole wallet. A third part has the
-- rows that were moved to another account. Those moved in from another are left
-- out: their bank sends them there, and one like it here is another payment.
SELECT t.id, t.import_ref, CAST(d.day IS NOT NULL AS INTEGER) AS by_own_date
FROM transactions t
LEFT JOIN import_ref_days d ON d.account_id = t.account_id AND d.import_ref = t.import_ref
WHERE +t.wallet_id = sqlc.arg(wallet_id) AND t.account_id = sqlc.arg(account_id)
  AND t.amount = sqlc.arg(amount)
  AND t.date IN (sqlc.arg(booking_date), sqlc.arg(value_date))
  AND t.date >= sqlc.arg(since)
  AND t.import_ref LIKE 'enablebanking:%'
  AND (d.day IS NULL OR d.day >= sqlc.arg(since) OR d.booked = 0)
  AND NOT EXISTS (SELECT 1 FROM merged_import_refs f
    WHERE f.transaction_id = t.id AND f.import_ref = t.import_ref AND f.account_id <> t.account_id)
UNION ALL
SELECT t.id, t.import_ref, 0
FROM import_ref_days d
CROSS JOIN transactions t ON t.account_id = d.account_id AND t.import_ref = d.import_ref
WHERE t.wallet_id = sqlc.arg(wallet_id) AND d.account_id = sqlc.arg(account_id)
  AND t.amount = sqlc.arg(amount)
  AND d.day IN (sqlc.arg(booking_date), sqlc.arg(value_date))
  AND d.day >= sqlc.arg(since)
  AND t.import_ref LIKE 'enablebanking:%'
  AND NOT EXISTS (SELECT 1 FROM merged_import_refs f
    WHERE f.transaction_id = t.id AND f.import_ref = t.import_ref AND f.account_id <> t.account_id)
UNION ALL
SELECT t.id, t.import_ref, 0
FROM merged_import_refs m
CROSS JOIN transactions t ON t.id = m.transaction_id AND t.import_ref = m.import_ref AND t.account_id <> m.account_id
LEFT JOIN import_ref_days d ON d.account_id = m.account_id AND d.import_ref = m.import_ref
WHERE t.wallet_id = sqlc.arg(wallet_id) AND m.account_id = sqlc.arg(account_id)
  AND t.amount = sqlc.arg(amount)
  AND COALESCE(d.day, t.date) IN (sqlc.arg(booking_date), sqlc.arg(value_date))
  AND COALESCE(d.day, t.date) >= sqlc.arg(since)
  AND t.import_ref LIKE 'enablebanking:%'
ORDER BY 1;

-- name: ListImportRefDays :many
-- The days kept for an account's refs, with the amount of the transaction that
-- has the ref now: none when it was deleted. It may have been moved to another
-- account.
SELECT d.import_ref, d.day, d.booked, t.amount FROM import_ref_days d
LEFT JOIN merged_import_refs m ON m.account_id = d.account_id AND m.import_ref = d.import_ref
LEFT JOIN transactions t ON t.import_ref = d.import_ref AND (t.id = m.transaction_id OR (t.account_id = d.account_id AND NOT EXISTS (SELECT 1 FROM merged_import_refs f
    WHERE f.transaction_id = t.id AND f.import_ref = t.import_ref AND f.account_id <> t.account_id)))
WHERE d.account_id = ?;

-- name: CountTransactionsOnBankDay :one
-- Transactions of this amount whose bank's day, kept because it is not their own
-- date, is the given one: for the duplicate mark of a file import. It runs for
-- every row of a file, so the few days are read first (CROSS JOIN).
SELECT COUNT(*) FROM import_ref_days d
CROSS JOIN transactions t ON t.account_id = d.account_id AND t.import_ref = d.import_ref
WHERE d.account_id = ? AND d.day = ? AND t.amount = ?;

-- name: KeepImportRefDay :exec
-- Keeps a transaction's date as its bank's day before the date, or the row that
-- has its ref, becomes another one: call it before every UpdateTransaction that
-- can change the date, and before a merge moves the ref. date is the one the ref
-- will be on. A day kept before stays, being the bank's. One that the date came
-- back to, or that an undone merge put back, says the same as none: only whether
-- it had booked is brought up to date. A pending one that is reconciled counts as
-- booked: its own date then says nothing of the bank's, and a new payment on it
-- would be left out. It can come in twice instead. The day belongs to the account
-- the ref does (GetImportRefAccount).
INSERT INTO import_ref_days (account_id, import_ref, day, booked)
SELECT a.id, t.import_ref, t.date, t.status = 2 OR NOT EXISTS (
  SELECT 1 FROM pending_import_refs p WHERE p.account_id = a.id AND p.import_ref = t.import_ref)
FROM transactions t
JOIN accounts a ON a.id = COALESCE((
  SELECT m.account_id FROM merged_import_refs m
  WHERE m.transaction_id = t.id AND m.import_ref = t.import_ref AND m.account_id <> t.account_id), t.account_id)
WHERE t.id = sqlc.arg(id) AND t.import_ref <> '' AND t.date <> sqlc.arg(date)
ON CONFLICT (account_id, import_ref) DO UPDATE SET booked = max(booked, excluded.booked)
WHERE import_ref_days.day = excluded.day;

-- name: UpsertImportRefDay :exec
INSERT INTO import_ref_days (account_id, import_ref, day, booked) VALUES (?, ?, ?, ?)
ON CONFLICT (account_id, import_ref) DO UPDATE SET day = excluded.day, booked = excluded.booked;

-- name: GetImportRefDay :one
SELECT day, booked FROM import_ref_days WHERE account_id = ? AND import_ref = ?;

-- name: DeleteImportRefDay :exec
-- The day of a ref that a transaction still carries stays.
DELETE FROM import_ref_days WHERE import_ref_days.account_id = ? AND import_ref_days.import_ref = ?
  AND NOT EXISTS (SELECT 1 FROM transactions t
    WHERE t.account_id = import_ref_days.account_id AND t.import_ref = import_ref_days.import_ref)
  AND NOT EXISTS (SELECT 1 FROM merged_import_refs m JOIN transactions t ON t.id = m.transaction_id AND t.import_ref = m.import_ref
    WHERE m.account_id = import_ref_days.account_id AND m.import_ref = import_ref_days.import_ref);

-- name: InsertPendingImportRef :exec
INSERT INTO pending_import_refs (account_id, import_ref) VALUES (?, ?) ON CONFLICT DO NOTHING;

-- name: DeletePendingImportRef :exec
DELETE FROM pending_import_refs WHERE account_id = ? AND import_ref = ?;

-- name: ListPendingImportRefs :many
SELECT import_ref FROM pending_import_refs WHERE account_id = ?;

-- name: CountPendingImportRef :one
SELECT COUNT(*) FROM pending_import_refs WHERE account_id = ? AND import_ref = ?;

-- name: AddPendingImportRef :exec
-- A ref the bank gives as pending, for a transaction that carries it or that it
-- was merged into. Not for one with a booked form merged into it: that one says
-- the movement has booked, whatever the bank still gives of the other. The one
-- that carries it may have been moved to another account.
INSERT INTO pending_import_refs (account_id, import_ref)
SELECT sqlc.arg(account_id), sqlc.arg(import_ref) WHERE EXISTS (
  SELECT 1 FROM merged_import_refs m JOIN transactions t ON t.id = m.transaction_id
  WHERE m.account_id = sqlc.arg(account_id) AND m.import_ref = sqlc.arg(import_ref) AND t.import_ref <> m.import_ref
) OR EXISTS (
  SELECT 1 FROM transactions t
  WHERE t.import_ref = sqlc.arg(import_ref) AND (t.account_id = sqlc.arg(account_id) OR t.id IN (
    SELECT o.transaction_id FROM merged_import_refs o
    WHERE o.account_id = sqlc.arg(account_id) AND o.import_ref = sqlc.arg(import_ref))) AND NOT EXISTS (
    SELECT 1 FROM merged_import_refs m
    WHERE m.account_id = sqlc.arg(account_id) AND m.transaction_id = t.id AND m.import_ref <> t.import_ref
      AND m.import_ref LIKE 'enablebanking:%'
      AND NOT EXISTS (SELECT 1 FROM pending_import_refs p WHERE p.account_id = m.account_id AND p.import_ref = m.import_ref)))
ON CONFLICT DO NOTHING;

-- name: ListPendingRefsOfReconciled :many
-- The pending refs of reconciled transactions, each with every ref that the bank
-- may book it under: its own, and those merged into it. No sync settles these.
-- own is 0 for a ref merged into a transaction of another provider. The last part
-- has the transactions that were moved to another account, whose own ref is among
-- those recorded for this one.
-- CROSS JOIN: the few pending refs first, not every transaction of the account.
SELECT p.import_ref, p.import_ref AS booked_as, 1 AS own, t.date, t.amount FROM pending_import_refs p
CROSS JOIN transactions t ON t.account_id = p.account_id AND t.import_ref = p.import_ref
WHERE p.account_id = sqlc.arg(account_id) AND t.status >= 2 AND NOT EXISTS (SELECT 1 FROM merged_import_refs f
    WHERE f.transaction_id = t.id AND f.import_ref = t.import_ref AND f.account_id <> t.account_id)
UNION ALL
SELECT p.import_ref, m.import_ref, 1, t.date, t.amount FROM pending_import_refs p
JOIN transactions t ON t.account_id = p.account_id AND t.import_ref = p.import_ref
JOIN merged_import_refs m ON m.account_id = p.account_id AND m.transaction_id = t.id
WHERE p.account_id = sqlc.arg(account_id) AND t.status >= 2 AND NOT EXISTS (SELECT 1 FROM merged_import_refs f
    WHERE f.transaction_id = t.id AND f.import_ref = t.import_ref AND f.account_id <> t.account_id)
UNION ALL
SELECT p.import_ref, p.import_ref, 0, t.date, t.amount FROM pending_import_refs p
JOIN merged_import_refs m ON m.account_id = p.account_id AND m.import_ref = p.import_ref
JOIN transactions t ON t.id = m.transaction_id
WHERE p.account_id = sqlc.arg(account_id) AND t.status >= 2 AND t.import_ref NOT LIKE 'enablebanking:%'
UNION ALL
SELECT p.import_ref, m.import_ref, 1, t.date, t.amount FROM pending_import_refs p
JOIN merged_import_refs own ON own.account_id = p.account_id AND own.import_ref = p.import_ref
JOIN transactions t ON t.id = own.transaction_id AND t.import_ref = p.import_ref
JOIN merged_import_refs m ON m.account_id = p.account_id AND m.transaction_id = t.id
WHERE p.account_id = sqlc.arg(account_id) AND t.status >= 2;

-- name: CarryPendingImportRef :exec
-- Before a transaction gets a new ref: that one is as pending as its own. Not for
-- a reconciled one, whose new ref the bank has booked and no sync settles.
-- account_id is the one the bank feeds: the row may have been moved to another.
INSERT INTO pending_import_refs (account_id, import_ref)
SELECT p.account_id, sqlc.arg(new_ref) FROM transactions t
JOIN pending_import_refs p ON p.account_id = sqlc.arg(account_id) AND p.import_ref = t.import_ref
WHERE t.id = sqlc.arg(id) AND t.status < 2
ON CONFLICT DO NOTHING;

-- name: ListOtherEBConsentsForAccount :many
-- The consent end of every other Enable Banking connection that feeds the
-- account: their rows share its ref prefix, so a sync cannot tell them from
-- its own (#916).
SELECT c.valid_until FROM bank_links l
JOIN bank_connections c ON c.id = l.connection_id
WHERE c.wallet_id = sqlc.arg(wallet_id) AND l.account_id = sqlc.arg(account_id)
  AND l.connection_id <> sqlc.arg(connection_id) AND c.provider = 'enablebanking';
