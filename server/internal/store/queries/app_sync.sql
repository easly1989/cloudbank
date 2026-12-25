-- name: BeginSyncEpoch :exec
-- The server started: see 0086. Nothing to do while no phone is linked.
INSERT INTO sync_epochs (id, seq) SELECT lower(hex(randomblob(16))), seq FROM sync_state WHERE linked = 1;

-- name: PruneSyncEpochs :exec
-- A phone that comes back after this many starts takes a full copy.
DELETE FROM sync_epochs WHERE n <= (SELECT MAX(n) FROM sync_epochs) - 1000;

-- name: GetSyncPlace :one
SELECT e.id AS epoch, s.seq FROM sync_state s, sync_epochs e ORDER BY e.n DESC LIMIT 1;

-- name: GetSyncEpochEnd :one
-- The seq an epoch got to: where the next began, or now.
SELECT CAST(COALESCE((SELECT x.seq FROM sync_epochs x WHERE x.n > e.n ORDER BY x.n LIMIT 1), s.seq) AS INTEGER) AS seq
FROM sync_epochs e, sync_state s WHERE e.id = ?;

-- name: ListSyncWallets :many
SELECT wallet_id FROM wallet_members WHERE user_id = ? ORDER BY wallet_id;

-- name: ListSyncChanges :many
-- What changed in the user's wallets, and their own profile. Lines of wallets
-- that are not theirs, deleted rows included, are not theirs to see. A line
-- does not say whose a dashboard pin was, so the ids of the other members'
-- deleted pins are told too: a number, and nothing else of the pin. Accepted.
SELECT tbl, row_id, seq, deleted FROM sync_changes
WHERE seq > sqlc.arg(since) AND (
    wallet_id IN (SELECT m.wallet_id FROM wallet_members m WHERE m.user_id = sqlc.arg(user_id))
    OR (tbl = 'user_profile' AND row_id = sqlc.arg(user_id)))
ORDER BY seq LIMIT sqlc.arg(max);

-- name: GetSyncSeq :one
SELECT seq FROM sync_state;

-- name: SyncChangedByOthers :one
-- Whether something the user may see changed after since, but for what this
-- phone's own requests did. The visible lines are ListSyncChanges'.
SELECT CAST(EXISTS (
    SELECT 1 FROM sync_changes c
    WHERE c.seq > sqlc.arg(since) AND (
        c.wallet_id IN (SELECT m.wallet_id FROM wallet_members m WHERE m.user_id = sqlc.arg(user_id))
        OR (c.tbl = 'user_profile' AND c.row_id = sqlc.arg(user_id)))
    AND NOT EXISTS (
        SELECT 1 FROM sync_receipts r
        WHERE r.phone_id = sqlc.arg(phone_id) AND r.seq_to >= c.seq AND r.seq_from < c.seq)
) AS INTEGER) AS changed;

-- name: ListSyncCreated :many
-- The rows made after since, or put back, that are still there.
SELECT tbl, row_id, wallet_id FROM sync_changes
WHERE seq > sqlc.arg(since) AND created > sqlc.arg(since) AND deleted = 0 ORDER BY tbl, row_id;

-- name: GetSyncReceipt :one
SELECT * FROM sync_receipts WHERE phone_id = ? AND request_id = ?;

-- name: AddSyncReceipt :exec
INSERT INTO sync_receipts (phone_id, request_id, request_hash, answer, seq_from, seq_to, phone_token, server_token)
VALUES (?, ?, ?, ?, ?, ?, ?, ?);

-- name: ForgetSyncReceipts :exec
DELETE FROM sync_receipts WHERE phone_id = sqlc.arg(phone_id) AND request_id IN (sqlc.slice(ids));

-- name: AddSyncAlias :exec
INSERT INTO sync_aliases (phone_id, tbl, phone_row, server_row, adopted, request_id) VALUES (?, ?, ?, ?, ?, ?);

-- name: GetSyncToken :one
-- A refused one has none; the phone may have made it again under its token.
SELECT server_token FROM sync_receipts WHERE phone_id = ? AND phone_token = ? AND server_token IS NOT NULL;
