-- name: InsertTransaction :one
INSERT INTO transactions (
    wallet_id, account_id, date, amount, payment_mode, status, info,
    payee_id, category_id, memo, is_split, import_ref, vehicle_id, origin, created_by
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: ListImportRefsForAccount :many
-- Not the Enable Banking refs of rows that were moved in: those belong to the
-- account they came from, and this one's bank can send the same.
SELECT DISTINCT t.import_ref
FROM transactions t
WHERE t.account_id = ? AND t.import_ref <> '' AND (t.import_ref NOT LIKE 'enablebanking:%' OR t.id NOT IN (
  SELECT o.id FROM merged_import_refs f
  JOIN transactions o ON o.id = f.transaction_id AND o.import_ref = f.import_ref AND o.account_id <> f.account_id));

-- name: ListImportRefMetaForAccount :many
-- As ListImportRefsForAccount, with the rows.
SELECT t.id, t.import_ref, t.status
FROM transactions t
WHERE t.account_id = ? AND t.import_ref <> '' AND (t.import_ref NOT LIKE 'enablebanking:%' OR t.id NOT IN (
  SELECT o.id FROM merged_import_refs f
  JOIN transactions o ON o.id = f.transaction_id AND o.import_ref = f.import_ref AND o.account_id <> f.account_id));

-- name: GetTransaction :one
SELECT * FROM transactions WHERE id = ? LIMIT 1;

-- name: ListTransactionsForAccount :many
SELECT t.*, p.name AS payee_name, c.name AS category_name
FROM transactions t
LEFT JOIN payees p ON p.id = t.payee_id
LEFT JOIN categories c ON c.id = t.category_id
WHERE t.account_id = ?
ORDER BY t.date DESC, t.id DESC
LIMIT ? OFFSET ?;

-- name: ListAccountRegister :many
-- The full account ledger ordered chronologically (date, then id) with a
-- server-computed cumulative delta. The application adds the account's initial
-- balance to produce each row's running balance.
SELECT
    t.id, t.account_id, t.date, t.amount, t.payment_mode, t.status, t.info,
    t.payee_id, t.category_id, t.memo, t.is_split, t.created_at, t.updated_at,
    p.name AS payee_name,
    c.name AS category_name,
    tr.id AS transfer_id,
    ot.account_id AS transfer_account_id,
    COALESCE((SELECT group_concat(tg.name, ',') FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id WHERE tt.transaction_id = t.id), '') AS tags,
    (SELECT COUNT(*) FROM attachments a WHERE a.transaction_id = t.id) AS attachment_count,
    CAST(t.import_ref LIKE 'mail:%' AS INTEGER) AS from_mail,
    CAST(SUM(t.amount) OVER (ORDER BY t.date, t.id ROWS UNBOUNDED PRECEDING) AS INTEGER) AS running_delta
FROM transactions t
LEFT JOIN payees p ON p.id = t.payee_id
LEFT JOIN categories c ON c.id = t.category_id
LEFT JOIN transfers tr ON tr.txn_from_id = t.id OR tr.txn_to_id = t.id
LEFT JOIN transactions ot ON ot.id = (CASE WHEN tr.txn_from_id = t.id THEN tr.txn_to_id ELSE tr.txn_from_id END)
WHERE t.account_id = ?
ORDER BY t.date, t.id;

-- name: ListLatestTransactionsForWallet :many
-- The wallet's latest transactions across all its accounts, newest first,
-- dated on or before the given day (#814). Each account gives its own latest
-- rows from the register index and only those are sorted: on 100k rows this
-- takes 0.1 ms, where sorting the whole wallet took 360.
SELECT t.*, p.name AS payee_name, c.name AS category_name
FROM accounts a
JOIN transactions t ON t.id IN (
    SELECT t2.id FROM transactions t2
    WHERE t2.account_id = a.id AND t2.date <= sqlc.arg(to_date)
    ORDER BY t2.date DESC, t2.id DESC
    LIMIT sqlc.arg(row_limit)
)
LEFT JOIN payees p ON p.id = t.payee_id
LEFT JOIN categories c ON c.id = t.category_id
WHERE a.wallet_id = sqlc.arg(wallet_id)
ORDER BY t.date DESC, t.id DESC
LIMIT sqlc.arg(row_limit);

-- name: CountTransactionsForAccount :one
SELECT COUNT(*) FROM transactions WHERE account_id = ?;

-- name: UpdateTransaction :exec
UPDATE transactions SET
    date = ?, amount = ?, payment_mode = ?, status = ?, info = ?,
    payee_id = ?, category_id = ?, memo = ?, is_split = ?, vehicle_id = ?,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = ?;

-- name: MoveTransaction :exec
UPDATE transactions SET
    account_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = ?;

-- name: UpdateTransactionStatus :exec
UPDATE transactions SET
    status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = ?;

-- name: SetTransactionCategory :exec
UPDATE transactions SET
    category_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = ?;

-- name: SetTransactionPayee :exec
UPDATE transactions SET
    payee_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = ?;

-- name: SetTransactionPaymentMode :exec
UPDATE transactions SET
    payment_mode = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = ?;

-- name: SetTransactionInfo :exec
UPDATE transactions SET
    info = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = ?;

-- name: SetTransactionTemplate :exec
UPDATE transactions SET template_id = ? WHERE id = ?;

-- name: DeleteTransaction :exec
DELETE FROM transactions WHERE id = ?;

-- name: FindDuplicateTransactions :many
SELECT * FROM transactions
WHERE account_id = ? AND amount = ? AND date >= ? AND date <= ?
ORDER BY date DESC;

-- name: FindMovedPendingTransactions :many
-- Pending rows of the bank that came to this account and were moved to another:
-- the row that books one is still sent for this account.
SELECT t.* FROM merged_import_refs m
CROSS JOIN transactions t ON t.id = m.transaction_id
WHERE m.account_id = ? AND t.account_id <> m.account_id AND t.import_ref = m.import_ref
  AND m.import_ref LIKE '%:pending:%'
  AND t.amount = ? AND t.date >= ? AND t.date <= ?
ORDER BY t.date DESC;

-- name: SearchTransactions :many
-- Wallet-wide register search: case-insensitive substring match of @q against
-- memo, info, payee name, category name and tag names (INSTR/LOWER, mirroring
-- the client-side filter), with optional account / date / amount / status
-- filters. Each row also carries the total match count (window) so the caller
-- can paginate.
SELECT t.id, t.account_id, t.date, t.amount, t.payment_mode, t.status, t.info,
       t.payee_id, t.category_id, t.memo, t.is_split, t.created_at, t.updated_at,
       a.name AS account_name,
       p.name AS payee_name,
       c.name AS category_name,
       COALESCE((SELECT group_concat(tg.name, ',') FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id WHERE tt.transaction_id = t.id), '') AS tags,
       CAST(COUNT(*) OVER () AS INTEGER) AS total_count
FROM transactions t
JOIN accounts a ON a.id = t.account_id
LEFT JOIN payees p ON p.id = t.payee_id
LEFT JOIN categories c ON c.id = t.category_id
WHERE t.wallet_id = sqlc.arg(wallet_id)
  AND (sqlc.arg(account_id) = 0 OR t.account_id = sqlc.arg(account_id))
  AND (sqlc.arg(from_date) = '' OR t.date >= sqlc.arg(from_date))
  AND (sqlc.arg(to_date) = '' OR t.date <= sqlc.arg(to_date))
  AND (sqlc.arg(status) = -1 OR t.status = sqlc.arg(status))
  AND (sqlc.arg(amount_min_set) = 0 OR t.amount >= sqlc.arg(amount_min))
  AND (sqlc.arg(amount_max_set) = 0 OR t.amount <= sqlc.arg(amount_max))
  AND (
    INSTR(LOWER(t.memo), LOWER(sqlc.arg(q))) > 0
    OR INSTR(LOWER(t.info), LOWER(sqlc.arg(q))) > 0
    OR INSTR(LOWER(p.name), LOWER(sqlc.arg(q))) > 0
    OR INSTR(LOWER(c.name), LOWER(sqlc.arg(q))) > 0
    OR EXISTS (SELECT 1 FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id
               WHERE tt.transaction_id = t.id AND INSTR(LOWER(tg.name), LOWER(sqlc.arg(q))) > 0)
  )
ORDER BY t.date DESC, t.id DESC
LIMIT sqlc.arg(lim) OFFSET sqlc.arg(off);
