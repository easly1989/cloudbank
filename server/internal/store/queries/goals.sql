-- name: InsertGoal :one
INSERT INTO goals (wallet_id, name, target_amount, target_date, account_id, note, position, closed_on)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: GetGoal :one
SELECT * FROM goals WHERE id = ? LIMIT 1;

-- name: ListGoalsForWallet :many
SELECT
    g.*,
    CAST(COALESCE((SELECT SUM(amount) FROM goal_contributions c WHERE c.goal_id = g.id), 0) AS INTEGER) AS saved
FROM goals g
WHERE g.wallet_id = ?
ORDER BY g.position, g.name;

-- name: GoalSaved :one
SELECT CAST(COALESCE(SUM(amount), 0) AS INTEGER) FROM goal_contributions WHERE goal_id = ?;

-- name: UpdateGoal :exec
UPDATE goals
SET name = ?, target_amount = ?, target_date = ?, account_id = ?, note = ?, position = ?
WHERE id = ?;

-- name: SetGoalClosed :exec
UPDATE goals SET closed_on = ? WHERE id = ?;

-- name: DeleteGoal :exec
DELETE FROM goals WHERE id = ?;

-- name: InsertContribution :one
INSERT INTO goal_contributions (goal_id, date, amount, note, scheduled)
VALUES (?, ?, ?, ?, ?)
RETURNING *;

-- name: ListContributionsForGoal :many
SELECT * FROM goal_contributions WHERE goal_id = ? ORDER BY date DESC, id DESC;

-- name: GetContribution :one
SELECT * FROM goal_contributions WHERE id = ? LIMIT 1;

-- name: DeleteContribution :exec
DELETE FROM goal_contributions WHERE id = ?;

-- name: InsertGoalRepeat :one
INSERT INTO goal_repeats (goal_id, amount, note, unit, every_n, start_date, done, until_reached, end_date)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
RETURNING *;

-- name: GetGoalRepeat :one
SELECT * FROM goal_repeats WHERE id = ? LIMIT 1;

-- name: ListRepeatsForGoal :many
SELECT * FROM goal_repeats WHERE goal_id = ? ORDER BY id;

-- name: ListOpenGoalRepeatIDs :many
SELECT r.id FROM goal_repeats r JOIN goals g ON g.id = r.goal_id
WHERE g.closed_on IS NULL ORDER BY r.id;

-- name: UpdateGoalRepeat :exec
UPDATE goal_repeats
SET amount = ?, note = ?, unit = ?, every_n = ?, start_date = ?, done = ?, until_reached = ?, end_date = ?
WHERE id = ?;

-- name: SetGoalRepeatDone :exec
UPDATE goal_repeats SET done = ? WHERE id = ?;

-- name: DeleteGoalRepeat :exec
DELETE FROM goal_repeats WHERE id = ?;
