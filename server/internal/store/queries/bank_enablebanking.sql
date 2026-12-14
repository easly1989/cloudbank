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
-- its booking or value date, no earlier than the fetched window.
SELECT id, import_ref
FROM transactions
WHERE wallet_id = sqlc.arg(wallet_id) AND account_id = sqlc.arg(account_id)
  AND amount = sqlc.arg(amount)
  AND date IN (sqlc.arg(booking_date), sqlc.arg(value_date))
  AND date >= sqlc.arg(since)
  AND import_ref LIKE 'enablebanking:%'
ORDER BY id;

-- name: ListOtherEBConsentsForAccount :many
-- The consent end of every other Enable Banking connection that feeds the
-- account: their rows share its ref prefix, so a sync cannot tell them from
-- its own (#916).
SELECT c.valid_until FROM bank_links l
JOIN bank_connections c ON c.id = l.connection_id
WHERE c.wallet_id = sqlc.arg(wallet_id) AND l.account_id = sqlc.arg(account_id)
  AND l.connection_id <> sqlc.arg(connection_id) AND c.provider = 'enablebanking';
