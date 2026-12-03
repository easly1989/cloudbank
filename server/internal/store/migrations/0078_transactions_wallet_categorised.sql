-- The statistics by category (#834): a wallet's categorised plain rows by
-- date, with what the report reads of them, so a period's statistics read only
-- that period's rows, from the index alone, instead of every row of the
-- wallet. On 100k rows a month went from about 60 ms to 9, ten years from 140
-- to 90.
-- Partial on purpose: a query uses it only when it asks for both conditions.
-- A full (wallet_id, date, ...) index was taken by the dashboard's flow and
-- Review's lists too, which read columns it lacks: visiting the table in date
-- order made them two to three times slower.
CREATE INDEX idx_transactions_wallet_categorised ON transactions (wallet_id, date, category_id, amount, account_id, payee_id)
WHERE is_split = 0 AND category_id IS NOT NULL;
