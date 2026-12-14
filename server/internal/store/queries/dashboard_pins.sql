-- Pins (#903): every query names the wallet and the user, so a pin is only
-- ever read or removed by the user who made it, in the wallet they made it in.

-- name: ListDashboardPins :many
SELECT * FROM dashboard_pins
WHERE wallet_id = ? AND user_id = ?
ORDER BY id;

-- name: FindDashboardPin :one
SELECT * FROM dashboard_pins
WHERE wallet_id = sqlc.arg(wallet_id) AND user_id = sqlc.arg(user_id) AND kind = sqlc.arg(kind)
  AND COALESCE(account_id, category_id, goal_id, 0) = sqlc.arg(target_id)
  AND COALESCE(report, '') = sqlc.arg(report)
LIMIT 1;

-- The cap and the insert in one statement: two pins at once cannot both
-- squeeze under it. No row back means the user's pins are full.
-- name: InsertDashboardPin :one
INSERT INTO dashboard_pins (wallet_id, user_id, kind, account_id, category_id, goal_id, report, created_at)
SELECT sqlc.arg(wallet_id), sqlc.arg(user_id), sqlc.arg(kind), sqlc.narg(account_id), sqlc.narg(category_id),
       sqlc.narg(goal_id), sqlc.narg(report), sqlc.arg(created_at)
WHERE (SELECT COUNT(*) FROM dashboard_pins p WHERE p.wallet_id = sqlc.arg(wallet_id) AND p.user_id = sqlc.arg(user_id)) < sqlc.arg(max_pins)
RETURNING *;

-- name: DeleteDashboardPin :execrows
DELETE FROM dashboard_pins WHERE id = ? AND wallet_id = ? AND user_id = ?;
