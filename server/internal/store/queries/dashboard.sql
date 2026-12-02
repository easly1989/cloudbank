-- name: AccountBalanceDeltas :many
-- Per-account transaction sums using the same definitions as the register
-- header: future = all, today = dated on/before today, bank = reconciled(2)
-- dated on/before today. The application adds each account's initial balance.
-- It goes through the wallet's accounts so each account's rows are read from
-- idx_transactions_account_date alone, without the table (#832).
SELECT
    t.account_id,
    CAST(SUM(t.amount) AS INTEGER) AS future_delta,
    CAST(SUM(CASE WHEN t.date <= sqlc.arg(today) THEN t.amount ELSE 0 END) AS INTEGER) AS today_delta,
    CAST(SUM(CASE WHEN t.status = 2 AND t.date <= sqlc.arg(today) THEN t.amount ELSE 0 END) AS INTEGER) AS bank_delta,
    CAST(COALESCE(MAX(CASE WHEN t.status = 2 THEN t.date END), '') AS TEXT) AS last_reconciled
FROM accounts a
JOIN transactions t ON t.account_id = a.id
WHERE a.wallet_id = sqlc.arg(wallet_id)
GROUP BY t.account_id;

-- name: CategoryExpenseTotals :many
-- Category amounts in a date range, from both plain transactions and split
-- lines, summed by category and account currency so the app can convert to
-- base. Summed here, not in Go: a wallet's whole history is 100k rows. Rows are
-- read as in MonthlyIncomeExpense (#832). A sum in another currency is
-- rounded to base once, not row by row, so it can differ by a cent from the
-- old per-row sum, and is the closer of the two.
SELECT x.category_id AS category_id, CAST(SUM(x.amount) AS INTEGER) AS amount, x.currency_id AS currency_id
FROM (
SELECT t.category_id AS category_id, t.amount AS amount, a.currency_id AS currency_id
FROM transactions t
JOIN accounts a ON a.id = t.account_id
WHERE t.wallet_id = sqlc.arg(wallet_id)
  AND t.is_split = 0
  AND t.category_id IS NOT NULL
  AND t.category_id NOT IN (SELECT cc.id FROM categories cc LEFT JOIN categories pp ON pp.id = cc.parent_id WHERE cc.wallet_id = sqlc.arg(wallet_id) AND (cc.no_report = 1 OR pp.no_report = 1))
  AND t.date >= sqlc.arg(from_date)
  AND t.date <= sqlc.arg(to_date)
UNION ALL
SELECT s.category_id AS category_id, s.amount AS amount, a.currency_id AS currency_id
FROM splits s
CROSS JOIN transactions t ON t.id = s.transaction_id
JOIN accounts a ON a.id = t.account_id
WHERE t.wallet_id = sqlc.arg(wallet_id)
  AND s.category_id IS NOT NULL
  AND s.category_id NOT IN (SELECT cc.id FROM categories cc LEFT JOIN categories pp ON pp.id = cc.parent_id WHERE cc.wallet_id = sqlc.arg(wallet_id) AND (cc.no_report = 1 OR pp.no_report = 1))
  AND t.date >= sqlc.arg(from_date)
  AND t.date <= sqlc.arg(to_date)
) x
GROUP BY x.category_id, x.currency_id;

-- name: PayeeExpenseTotals :many
-- What went out to each payee in a date range, by account currency so the app
-- can convert to base. Payee is a per-transaction attribute, so split
-- transactions contribute via their parent's total amount. Money in is left
-- out row by row, as "where money goes" means (#832: summed here, not in Go).
SELECT t.payee_id AS payee_id, CAST(SUM(t.amount) AS INTEGER) AS amount, a.currency_id AS currency_id
FROM transactions t
JOIN accounts a ON a.id = t.account_id
WHERE t.wallet_id = sqlc.arg(wallet_id)
  AND t.payee_id IS NOT NULL
  AND t.amount < 0
  AND t.date >= sqlc.arg(from_date)
  AND t.date <= sqlc.arg(to_date)
GROUP BY t.payee_id, a.currency_id;

-- name: MonthlyIncomeExpense :many
-- Per-month income and expense totals in a date range, excluding internal
-- transfers (payment_mode 5), with each row's account currency for base
-- conversion. Drives the dashboard income/expense chart. A line counts by its
-- category's kind (#807): one in an expense category is spending even when it
-- is money in, so a refund lowers the spending, as the Categories page and the
-- budget count it. A line with no category counts by its sign. A split counts
-- once per line, under the line's own category.
-- Split lines are read from the splits first (CROSS JOIN keeps that order): a
-- wallet has few, and finding them from its transactions reads all of those.
-- Plain rows go through the wallet index: on a range of years, reading them
-- account by account visits the table out of order and is three times slower. The month is the date's first seven characters, as strftime would
-- give for a civil date, at a fraction of the cost (#832).
SELECT CAST(substr(x.date, 1, 7) AS TEXT) AS month, x.currency_id AS currency_id,
       CAST(SUM(CASE WHEN x.is_income = 1 OR (x.is_income IS NULL AND x.amount > 0) THEN x.amount ELSE 0 END) AS INTEGER) AS income,
       CAST(SUM(CASE WHEN x.is_income = 0 OR (x.is_income IS NULL AND x.amount < 0) THEN x.amount ELSE 0 END) AS INTEGER) AS expense
FROM (
  SELECT t.date AS date, a.currency_id AS currency_id, t.amount AS amount, c.is_income AS is_income
  FROM transactions t
  JOIN accounts a ON a.id = t.account_id
  LEFT JOIN categories c ON c.id = t.category_id
  WHERE t.wallet_id = sqlc.arg(wallet_id)
    AND t.is_split = 0
    AND t.payment_mode <> 5
    AND (t.category_id IS NULL OR t.category_id NOT IN (SELECT cc.id FROM categories cc LEFT JOIN categories pp ON pp.id = cc.parent_id WHERE cc.wallet_id = sqlc.arg(wallet_id) AND (cc.no_report = 1 OR pp.no_report = 1)))
    AND t.date >= sqlc.arg(from_date)
    AND t.date <= sqlc.arg(to_date)
  UNION ALL
  SELECT t.date AS date, a.currency_id AS currency_id, s.amount AS amount, c.is_income AS is_income
  FROM splits s
  CROSS JOIN transactions t ON t.id = s.transaction_id
  JOIN accounts a ON a.id = t.account_id
  LEFT JOIN categories c ON c.id = s.category_id
  WHERE t.wallet_id = sqlc.arg(wallet_id)
    AND t.payment_mode <> 5
    AND (s.category_id IS NULL OR s.category_id NOT IN (SELECT cc.id FROM categories cc LEFT JOIN categories pp ON pp.id = cc.parent_id WHERE cc.wallet_id = sqlc.arg(wallet_id) AND (cc.no_report = 1 OR pp.no_report = 1)))
    AND t.date >= sqlc.arg(from_date)
    AND t.date <= sqlc.arg(to_date)
) x
GROUP BY month, x.currency_id;
