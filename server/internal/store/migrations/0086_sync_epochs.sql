-- How far a phone's copy can be trusted (#981). sync_state.seq alone cannot say:
-- a restored backup takes it back, and it later reaches the same number with
-- other rows. A backup is restored with the server stopped, so every start of
-- the server (store.Open), and every start of the recording, begins an epoch
-- with a random id, at the seq it finds. The ones before stay, each ended by the
-- next: a phone's place, an epoch and a seq, holds if this database has that
-- epoch and the epoch got that far. After a restore, places past the backup do
-- not, and an ordinary restart costs no phone its copy.
CREATE TABLE sync_epochs (
    n   INTEGER PRIMARY KEY,
    id  TEXT    NOT NULL UNIQUE,
    seq INTEGER NOT NULL
);
CREATE TRIGGER sync_state_linked AFTER UPDATE OF linked ON sync_state WHEN NEW.linked = 1 AND OLD.linked = 0 BEGIN
    INSERT INTO sync_epochs (id, seq) VALUES (lower(hex(randomblob(16))), NEW.seq);
END;
-- What changes from here on is not recorded: no place from before holds.
CREATE TRIGGER sync_state_unlinked_epochs AFTER UPDATE OF linked ON sync_state WHEN NEW.linked = 0 BEGIN
    DELETE FROM sync_epochs;
END;

-- A row that names its wallet only through its parent lost it when a cascade
-- took the parent first (0083). Its line has to name the wallet, so that it goes
-- to the people of that wallet and to nobody else: written just before the
-- parent goes, and kept by the line of the delete.
CREATE TRIGGER sync_accounts_bef BEFORE DELETE ON accounts WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'asset_valuations', id, OLD.wallet_id, 0, 0 FROM asset_valuations WHERE account_id = OLD.id; END;
CREATE TRIGGER sync_currencies_bef BEFORE DELETE ON currencies WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'exchange_rates', id, OLD.wallet_id, 0, 0 FROM exchange_rates WHERE currency_id = OLD.id; END;
CREATE TRIGGER sync_goals_bef BEFORE DELETE ON goals WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'goal_contributions', id, OLD.wallet_id, 0, 0 FROM goal_contributions WHERE goal_id = OLD.id; INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'goal_repeats', id, OLD.wallet_id, 0, 0 FROM goal_repeats WHERE goal_id = OLD.id; END;
CREATE TRIGGER sync_transactions_bef BEFORE DELETE ON transactions WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transfers', id, OLD.wallet_id, 0, 0 FROM transfers WHERE txn_from_id = OLD.id; END;

-- An infinite rate (the inverse of one next to zero, or "inf" in an imported
-- file) cannot be written as JSON, and no phone could sync past it. The server
-- no longer takes one; those there are go back to 0, a rate never set.
UPDATE currencies SET rate = 0 WHERE rate IN (9e999, -9e999);
UPDATE exchange_rates SET rate = 0 WHERE rate IN (9e999, -9e999);
