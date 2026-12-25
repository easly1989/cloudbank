-- name: CountLinkedPhones :one
SELECT COUNT(*) FROM linked_phones WHERE user_id = ? AND unlinked_at IS NULL;

-- name: ListLinkedPhones :many
SELECT * FROM linked_phones WHERE user_id = ? AND unlinked_at IS NULL ORDER BY created_at DESC, id DESC;

-- name: CreateLinkedPhone :one
INSERT INTO linked_phones (user_id, name, credential_hash, created_at, last_seen_at)
VALUES (?, ?, ?, ?, ?)
RETURNING *;

-- name: GetLinkedPhoneByHash :one
SELECT * FROM linked_phones WHERE credential_hash = ?;

-- name: TouchLinkedPhone :exec
UPDATE linked_phones SET last_seen_at = ? WHERE id = ?;

-- name: RenameLinkedPhone :execrows
UPDATE linked_phones SET name = ? WHERE id = ? AND user_id = ? AND unlinked_at IS NULL;

-- name: UnlinkPhone :execrows
UPDATE linked_phones SET unlinked_at = ? WHERE id = ? AND user_id = ? AND unlinked_at IS NULL;
