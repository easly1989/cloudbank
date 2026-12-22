-- name: GetDatabaseBackupSchedule :one
SELECT id, frequency, keep, last_run_at, last_error
FROM backup_schedules WHERE wallet_id IS NULL;

-- name: GetWalletBackupSchedule :one
SELECT id, frequency, keep, last_run_at, last_error
FROM backup_schedules WHERE wallet_id = ?;

-- name: SetDatabaseBackupSchedule :exec
UPDATE backup_schedules SET frequency = ?, keep = ? WHERE wallet_id IS NULL;

-- name: SetWalletBackupSchedule :exec
INSERT INTO backup_schedules (wallet_id, frequency, keep) VALUES (?, ?, ?)
ON CONFLICT (wallet_id) DO UPDATE SET frequency = excluded.frequency, keep = excluded.keep;

-- name: ListActiveBackupSchedules :many
SELECT id, wallet_id, frequency, keep, last_run_at, last_error
FROM backup_schedules WHERE frequency != 'off' ORDER BY id;

-- name: RecordBackupRun :exec
UPDATE backup_schedules SET last_run_at = ?, last_error = ? WHERE id = ?;
