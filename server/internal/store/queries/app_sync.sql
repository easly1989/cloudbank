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
