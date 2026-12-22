-- The integrity check's set-aside marks (#958). The check itself reads and
-- writes them in internal/integrity; these are for the undo of a merge.

-- name: ListIntegrityIgnoredFor :many
SELECT type FROM integrity_ignored WHERE transaction_id = ? ORDER BY type;

-- name: InsertIntegrityIgnored :exec
INSERT OR IGNORE INTO integrity_ignored (wallet_id, transaction_id, type) VALUES (?, ?, ?);
