-- What changed since a phone last asked. sync_changes holds one line per
-- changed row, deleted ones too, written by triggers so that no write path can
-- forget it. Nothing is written until a device is linked.
--
-- Left out on purpose, each with its reason in store/sync_changes_test.go,
-- which fails for a table on neither side: what only the server uses (bank,
-- mail, AI, notifications, sign-in, backups).
--
-- users holds the password hash and the 2FA secret, so it is not captured under
-- its own name: its lines say 'user_profile', which is no table, and a sender
-- that copies "the row of tbl" fails instead of sending secrets. Only the
-- columns a phone may get for its own user move a line, the preferences among
-- them. Of anyone else a phone gets the name.

-- First, ids that are never used again after a delete, as everywhere else: a
-- phone must not take a new row for one it saw deleted. SQLite can only add
-- AUTOINCREMENT by rebuilding the table. No table refers to these two, so
-- dropping the old ones cascades to nothing. A row whose wallet, member or
-- pinned item is gone is left behind: the app never makes one, but a database
-- edited by hand can hold some, and copying one would stop the server at start.
CREATE TABLE dashboard_pins_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    wallet_id   INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    kind        TEXT    NOT NULL CHECK (kind IN ('account', 'budget', 'goal', 'report')),
    account_id  INTEGER REFERENCES accounts (id) ON DELETE CASCADE,
    category_id INTEGER REFERENCES categories (id) ON DELETE CASCADE,
    goal_id     INTEGER REFERENCES goals (id) ON DELETE CASCADE,
    report      TEXT,
    created_at  TEXT    NOT NULL,
    FOREIGN KEY (wallet_id, user_id) REFERENCES wallet_members (wallet_id, user_id) ON DELETE CASCADE,
    CHECK (
        (kind = 'account' AND account_id IS NOT NULL AND category_id IS NULL AND goal_id IS NULL AND report IS NULL) OR
        (kind = 'budget' AND category_id IS NOT NULL AND account_id IS NULL AND goal_id IS NULL AND report IS NULL) OR
        (kind = 'goal' AND goal_id IS NOT NULL AND account_id IS NULL AND category_id IS NULL AND report IS NULL) OR
        (kind = 'report' AND report IS NOT NULL AND account_id IS NULL AND category_id IS NULL AND goal_id IS NULL)
    )
);
INSERT INTO dashboard_pins_new (id, wallet_id, user_id, kind, account_id, category_id, goal_id, report, created_at)
    SELECT id, wallet_id, user_id, kind, account_id, category_id, goal_id, report, created_at FROM dashboard_pins p
    WHERE EXISTS (SELECT 1 FROM wallet_members m WHERE m.wallet_id = p.wallet_id AND m.user_id = p.user_id)
        AND (account_id IS NULL OR account_id IN (SELECT id FROM accounts))
        AND (category_id IS NULL OR category_id IN (SELECT id FROM categories))
        AND (goal_id IS NULL OR goal_id IN (SELECT id FROM goals));
DROP TABLE dashboard_pins;
ALTER TABLE dashboard_pins_new RENAME TO dashboard_pins;

-- One pin per item, per user and wallet.
CREATE UNIQUE INDEX idx_dashboard_pins_item ON dashboard_pins (
    wallet_id, user_id, kind, COALESCE(account_id, category_id, goal_id, 0), COALESCE(report, '')
);
CREATE INDEX idx_dashboard_pins_account ON dashboard_pins (account_id);
CREATE INDEX idx_dashboard_pins_category ON dashboard_pins (category_id);
CREATE INDEX idx_dashboard_pins_goal ON dashboard_pins (goal_id);
CREATE TRIGGER rev_dashboard_pins_ins AFTER INSERT ON dashboard_pins BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_dashboard_pins_upd AFTER UPDATE ON dashboard_pins BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_dashboard_pins_del AFTER DELETE ON dashboard_pins BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;

CREATE TABLE csv_mappings_new (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    wallet_id     INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
    -- The header row as a JSON array of column names, in order.
    header        TEXT    NOT NULL,
    -- field → column index, as JSON.
    mapping       TEXT    NOT NULL,
    date_format   TEXT    NOT NULL,
    decimal_char  TEXT    NOT NULL,
    invert_amount INTEGER NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (wallet_id, header)
);
INSERT INTO csv_mappings_new (id, wallet_id, header, mapping, date_format, decimal_char, invert_amount, created_at)
    SELECT id, wallet_id, header, mapping, date_format, decimal_char, invert_amount, created_at FROM csv_mappings
    WHERE wallet_id IN (SELECT id FROM wallets);
DROP TABLE csv_mappings;
ALTER TABLE csv_mappings_new RENAME TO csv_mappings;
CREATE TRIGGER rev_csv_mappings_ins AFTER INSERT ON csv_mappings BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_csv_mappings_upd AFTER UPDATE ON csv_mappings BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_csv_mappings_del AFTER DELETE ON csv_mappings BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;

-- linked is 1 while any device is linked. What changes while it is 0 is not
-- written down, so a device linked after such a gap needs a full copy.
CREATE TABLE sync_state (
    id     INTEGER PRIMARY KEY CHECK (id = 1),
    linked INTEGER NOT NULL DEFAULT 0,
    seq    INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sync_state (id) VALUES (1);

CREATE TABLE sync_changes (
    tbl        TEXT    NOT NULL,
    row_id     INTEGER NOT NULL,
    -- NULL for a user, and for a deleted row whose parent went first in the
    -- same cascade: the way to its wallet is gone, and phones still need the line.
    wallet_id  INTEGER,
    -- When it last changed, on sync_state's counter. No two lines share one.
    seq        INTEGER NOT NULL,
    changed_at TEXT    NOT NULL,
    -- The seq at which it was created, or put back after a delete; 0 if that
    -- was not recorded. An undo puts rows back under their ids, so a phone may
    -- know a row created after it last asked: a deleted line is always sent.
    created    INTEGER NOT NULL,
    deleted    INTEGER NOT NULL,
    PRIMARY KEY (tbl, row_id)
) WITHOUT ROWID;
CREATE INDEX idx_sync_changes_seq ON sync_changes (seq);

-- How a line is written: the triggers below insert into this view. An upsert,
-- not INSERT OR REPLACE: the conflict clause of the statement that fires a
-- trigger (UPDATE OR IGNORE when tags are merged) replaces the ones inside it,
-- but not an upsert's. A cascade that lost the wallet keeps the one known.
CREATE VIEW sync_record AS SELECT tbl, row_id, wallet_id, created, deleted FROM sync_changes;
CREATE TRIGGER sync_record_ins INSTEAD OF INSERT ON sync_record BEGIN
    UPDATE sync_state SET seq = seq + 1;
    INSERT INTO sync_changes (tbl, row_id, wallet_id, seq, changed_at, created, deleted)
    SELECT NEW.tbl, NEW.row_id, NEW.wallet_id, seq, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NEW.created * seq, NEW.deleted
        FROM sync_state WHERE id = 1
    ON CONFLICT (tbl, row_id) DO UPDATE SET
        wallet_id = COALESCE(excluded.wallet_id, wallet_id), seq = excluded.seq, changed_at = excluded.changed_at,
        created = MAX(created, excluded.created), deleted = excluded.deleted;
END;

-- Rows a route or another row names by id.
CREATE TRIGGER sync_wallets_ins AFTER INSERT ON wallets WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('wallets', NEW.id, NEW.id, 1, 0); END;
-- Every column but the revision, which every write to a wallet's data moves:
-- naming them keeps this trigger out of those writes altogether.
CREATE TRIGGER sync_wallets_upd AFTER UPDATE OF id, title, owner_name, base_currency_id, settings_json, created_at ON wallets WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('wallets', NEW.id, NEW.id, 0, 0); END;
CREATE TRIGGER sync_wallets_del AFTER DELETE ON wallets WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('wallets', OLD.id, OLD.id, 0, 1); END;
CREATE TRIGGER sync_accounts_ins AFTER INSERT ON accounts WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('accounts', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_accounts_upd AFTER UPDATE ON accounts WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('accounts', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_accounts_del AFTER DELETE ON accounts WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('accounts', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_assignments_ins AFTER INSERT ON assignments WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('assignments', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_assignments_upd AFTER UPDATE ON assignments WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('assignments', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_assignments_del AFTER DELETE ON assignments WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('assignments', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_attachments_ins AFTER INSERT ON attachments WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('attachments', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_attachments_upd AFTER UPDATE ON attachments WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('attachments', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_attachments_del AFTER DELETE ON attachments WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('attachments', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_budgets_ins AFTER INSERT ON budgets WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('budgets', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_budgets_upd AFTER UPDATE ON budgets WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('budgets', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_budgets_del AFTER DELETE ON budgets WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('budgets', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_categories_ins AFTER INSERT ON categories WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('categories', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_categories_upd AFTER UPDATE ON categories WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('categories', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_categories_del AFTER DELETE ON categories WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('categories', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_csv_mappings_ins AFTER INSERT ON csv_mappings WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('csv_mappings', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_csv_mappings_upd AFTER UPDATE ON csv_mappings WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('csv_mappings', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_csv_mappings_del AFTER DELETE ON csv_mappings WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('csv_mappings', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_currencies_ins AFTER INSERT ON currencies WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('currencies', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_currencies_upd AFTER UPDATE ON currencies WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('currencies', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_currencies_del AFTER DELETE ON currencies WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('currencies', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_dashboard_pins_ins AFTER INSERT ON dashboard_pins WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('dashboard_pins', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_dashboard_pins_upd AFTER UPDATE ON dashboard_pins WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('dashboard_pins', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_dashboard_pins_del AFTER DELETE ON dashboard_pins WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('dashboard_pins', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_duplicate_dismissals_ins AFTER INSERT ON duplicate_dismissals WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('duplicate_dismissals', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_duplicate_dismissals_upd AFTER UPDATE ON duplicate_dismissals WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('duplicate_dismissals', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_duplicate_dismissals_del AFTER DELETE ON duplicate_dismissals WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('duplicate_dismissals', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_goals_ins AFTER INSERT ON goals WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goals', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_goals_upd AFTER UPDATE ON goals WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goals', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_goals_del AFTER DELETE ON goals WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goals', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_payees_ins AFTER INSERT ON payees WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('payees', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_payees_upd AFTER UPDATE ON payees WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('payees', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_payees_del AFTER DELETE ON payees WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('payees', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_schedules_ins AFTER INSERT ON schedules WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('schedules', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_schedules_upd AFTER UPDATE ON schedules WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('schedules', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_schedules_del AFTER DELETE ON schedules WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('schedules', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_tags_ins AFTER INSERT ON tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('tags', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_tags_upd AFTER UPDATE ON tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('tags', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_tags_del AFTER DELETE ON tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('tags', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_templates_ins AFTER INSERT ON templates WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('templates', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_templates_upd AFTER UPDATE ON templates WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('templates', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_templates_del AFTER DELETE ON templates WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('templates', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_transactions_ins AFTER INSERT ON transactions WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('transactions', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_transactions_upd AFTER UPDATE ON transactions WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('transactions', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_transactions_del AFTER DELETE ON transactions WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('transactions', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_vehicles_ins AFTER INSERT ON vehicles WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('vehicles', NEW.id, NEW.wallet_id, 1, 0); END;
CREATE TRIGGER sync_vehicles_upd AFTER UPDATE ON vehicles WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('vehicles', NEW.id, NEW.wallet_id, 0, 0); END;
CREATE TRIGGER sync_vehicles_del AFTER DELETE ON vehicles WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('vehicles', OLD.id, OLD.wallet_id, 0, 1); END;
CREATE TRIGGER sync_asset_valuations_ins AFTER INSERT ON asset_valuations WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('asset_valuations', NEW.id, (SELECT wallet_id FROM accounts WHERE id = NEW.account_id), 1, 0); END;
CREATE TRIGGER sync_asset_valuations_upd AFTER UPDATE ON asset_valuations WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('asset_valuations', NEW.id, (SELECT wallet_id FROM accounts WHERE id = NEW.account_id), 0, 0); END;
CREATE TRIGGER sync_asset_valuations_del AFTER DELETE ON asset_valuations WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('asset_valuations', OLD.id, (SELECT wallet_id FROM accounts WHERE id = OLD.account_id), 0, 1); END;
CREATE TRIGGER sync_exchange_rates_ins AFTER INSERT ON exchange_rates WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('exchange_rates', NEW.id, (SELECT wallet_id FROM currencies WHERE id = NEW.currency_id), 1, 0); END;
CREATE TRIGGER sync_exchange_rates_upd AFTER UPDATE ON exchange_rates WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('exchange_rates', NEW.id, (SELECT wallet_id FROM currencies WHERE id = NEW.currency_id), 0, 0); END;
CREATE TRIGGER sync_exchange_rates_del AFTER DELETE ON exchange_rates WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('exchange_rates', OLD.id, (SELECT wallet_id FROM currencies WHERE id = OLD.currency_id), 0, 1); END;
CREATE TRIGGER sync_goal_contributions_ins AFTER INSERT ON goal_contributions WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goal_contributions', NEW.id, (SELECT wallet_id FROM goals WHERE id = NEW.goal_id), 1, 0); END;
CREATE TRIGGER sync_goal_contributions_upd AFTER UPDATE ON goal_contributions WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goal_contributions', NEW.id, (SELECT wallet_id FROM goals WHERE id = NEW.goal_id), 0, 0); END;
CREATE TRIGGER sync_goal_contributions_del AFTER DELETE ON goal_contributions WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goal_contributions', OLD.id, (SELECT wallet_id FROM goals WHERE id = OLD.goal_id), 0, 1); END;
CREATE TRIGGER sync_transfers_ins AFTER INSERT ON transfers WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('transfers', NEW.id, (SELECT wallet_id FROM transactions WHERE id = NEW.txn_from_id), 1, 0); END;
CREATE TRIGGER sync_transfers_upd AFTER UPDATE ON transfers WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('transfers', NEW.id, (SELECT wallet_id FROM transactions WHERE id = NEW.txn_from_id), 0, 0); END;
CREATE TRIGGER sync_transfers_del AFTER DELETE ON transfers WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('transfers', OLD.id, (SELECT wallet_id FROM transactions WHERE id = OLD.txn_from_id), 0, 1); END;

-- Rows without a page of their own: a change to their parent. When the parent is
-- gone already, its own line says so.
CREATE TRIGGER sync_assignment_tags_ins AFTER INSERT ON assignment_tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'assignments', id, wallet_id, 0, 0 FROM assignments WHERE id = NEW.assignment_id; END;
CREATE TRIGGER sync_assignment_tags_upd AFTER UPDATE ON assignment_tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'assignments', id, wallet_id, 0, 0 FROM assignments WHERE id IN (OLD.assignment_id, NEW.assignment_id); END;
CREATE TRIGGER sync_assignment_tags_del AFTER DELETE ON assignment_tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'assignments', id, wallet_id, 0, 0 FROM assignments WHERE id = OLD.assignment_id; END;
CREATE TRIGGER sync_integrity_ignored_ins AFTER INSERT ON integrity_ignored WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = NEW.transaction_id; END;
CREATE TRIGGER sync_integrity_ignored_upd AFTER UPDATE ON integrity_ignored WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id IN (OLD.transaction_id, NEW.transaction_id); END;
CREATE TRIGGER sync_integrity_ignored_del AFTER DELETE ON integrity_ignored WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = OLD.transaction_id; END;
CREATE TRIGGER sync_merged_import_refs_ins AFTER INSERT ON merged_import_refs WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'accounts', id, wallet_id, 0, 0 FROM accounts WHERE id = NEW.account_id; END;
CREATE TRIGGER sync_merged_import_refs_upd AFTER UPDATE ON merged_import_refs WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'accounts', id, wallet_id, 0, 0 FROM accounts WHERE id IN (OLD.account_id, NEW.account_id); END;
CREATE TRIGGER sync_merged_import_refs_del AFTER DELETE ON merged_import_refs WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'accounts', id, wallet_id, 0, 0 FROM accounts WHERE id = OLD.account_id; END;
CREATE TRIGGER sync_payee_cleanups_ins AFTER INSERT ON payee_cleanups WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id = NEW.wallet_id; END;
CREATE TRIGGER sync_payee_cleanups_upd AFTER UPDATE ON payee_cleanups WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER sync_payee_cleanups_del AFTER DELETE ON payee_cleanups WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id = OLD.wallet_id; END;
CREATE TRIGGER sync_recurring_ignored_ins AFTER INSERT ON recurring_ignored WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'payees', id, wallet_id, 0, 0 FROM payees WHERE id = NEW.payee_id; END;
CREATE TRIGGER sync_recurring_ignored_upd AFTER UPDATE ON recurring_ignored WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'payees', id, wallet_id, 0, 0 FROM payees WHERE id IN (OLD.payee_id, NEW.payee_id); END;
CREATE TRIGGER sync_recurring_ignored_del AFTER DELETE ON recurring_ignored WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'payees', id, wallet_id, 0, 0 FROM payees WHERE id = OLD.payee_id; END;
CREATE TRIGGER sync_review_snoozes_ins AFTER INSERT ON review_snoozes WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = NEW.transaction_id; END;
CREATE TRIGGER sync_review_snoozes_upd AFTER UPDATE ON review_snoozes WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id IN (OLD.transaction_id, NEW.transaction_id); END;
CREATE TRIGGER sync_review_snoozes_del AFTER DELETE ON review_snoozes WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = OLD.transaction_id; END;
CREATE TRIGGER sync_review_waiting_ins AFTER INSERT ON review_waiting WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = NEW.transaction_id; END;
CREATE TRIGGER sync_review_waiting_upd AFTER UPDATE ON review_waiting WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id IN (OLD.transaction_id, NEW.transaction_id); END;
CREATE TRIGGER sync_review_waiting_del AFTER DELETE ON review_waiting WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = OLD.transaction_id; END;
CREATE TRIGGER sync_splits_ins AFTER INSERT ON splits WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = NEW.transaction_id; END;
CREATE TRIGGER sync_splits_upd AFTER UPDATE ON splits WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id IN (OLD.transaction_id, NEW.transaction_id); END;
CREATE TRIGGER sync_splits_del AFTER DELETE ON splits WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = OLD.transaction_id; END;
CREATE TRIGGER sync_template_splits_ins AFTER INSERT ON template_splits WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'templates', id, wallet_id, 0, 0 FROM templates WHERE id = NEW.template_id; END;
CREATE TRIGGER sync_template_splits_upd AFTER UPDATE ON template_splits WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'templates', id, wallet_id, 0, 0 FROM templates WHERE id IN (OLD.template_id, NEW.template_id); END;
CREATE TRIGGER sync_template_splits_del AFTER DELETE ON template_splits WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'templates', id, wallet_id, 0, 0 FROM templates WHERE id = OLD.template_id; END;
CREATE TRIGGER sync_transaction_merges_ins AFTER INSERT ON transaction_merges WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id = NEW.wallet_id; END;
CREATE TRIGGER sync_transaction_merges_upd AFTER UPDATE ON transaction_merges WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER sync_transaction_merges_del AFTER DELETE ON transaction_merges WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id = OLD.wallet_id; END;
CREATE TRIGGER sync_transaction_tags_ins AFTER INSERT ON transaction_tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = NEW.transaction_id; END;
CREATE TRIGGER sync_transaction_tags_upd AFTER UPDATE ON transaction_tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id IN (OLD.transaction_id, NEW.transaction_id); END;
CREATE TRIGGER sync_transaction_tags_del AFTER DELETE ON transaction_tags WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'transactions', id, wallet_id, 0, 0 FROM transactions WHERE id = OLD.transaction_id; END;
CREATE TRIGGER sync_wallet_members_ins AFTER INSERT ON wallet_members WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id = NEW.wallet_id; END;
CREATE TRIGGER sync_wallet_members_upd AFTER UPDATE ON wallet_members WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER sync_wallet_members_del AFTER DELETE ON wallet_members WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) SELECT 'wallets', id, id, 0, 0 FROM wallets WHERE id = OLD.wallet_id; END;

-- People, as 'user_profile' (see above).
CREATE TRIGGER sync_users_ins AFTER INSERT ON users WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('user_profile', NEW.id, NULL, 1, 0); END;
CREATE TRIGGER sync_users_upd AFTER UPDATE OF username, email, is_admin, locale, theme, preferences, preferences_rev ON users WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('user_profile', NEW.id, NULL, 0, 0); END;
CREATE TRIGGER sync_users_del AFTER DELETE ON users WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('user_profile', OLD.id, NULL, 0, 1); END;
-- A new member may be older than the link: their row has to come with them.
CREATE TRIGGER sync_wallet_members_user AFTER INSERT ON wallet_members WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('user_profile', NEW.user_id, NULL, 0, 0); END;
