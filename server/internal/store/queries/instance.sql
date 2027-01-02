-- name: GetInstanceSetting :one
SELECT value FROM instance_settings WHERE key = ?;

-- name: SetInstanceSetting :exec
INSERT INTO instance_settings (key, value) VALUES (?, ?)
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

-- A number that only goes up.
-- name: RaiseInstanceSetting :exec
INSERT INTO instance_settings (key, value) VALUES (?, ?)
ON CONFLICT (key) DO UPDATE SET value = excluded.value
WHERE CAST(excluded.value AS INTEGER) > CAST(instance_settings.value AS INTEGER);
