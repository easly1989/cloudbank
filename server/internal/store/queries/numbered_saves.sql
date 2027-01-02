-- name: GetNumberedSave :one
SELECT hash, status, answer FROM numbered_saves WHERE number = ?;

-- name: AddNumberedSave :execlastid
INSERT INTO numbered_saves (number, hash, status, answer) VALUES (?, ?, ?, ?);

-- name: ForgetNumberedSaves :exec
DELETE FROM numbered_saves WHERE seq <= ?;
