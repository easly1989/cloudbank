-- The register pages its rows on the server (#844). Its running balance sums an
-- account's amounts in (date, id) order, and its filters read status, payee and
-- category. The 0036 index puts amount before the row id, so that order needs a
-- sort; this one holds the rows in register order with what the window and the
-- filters read, so the balance is an index-only scan.
CREATE INDEX idx_transactions_register ON transactions (account_id, date, id, amount, status, payee_id, category_id);
