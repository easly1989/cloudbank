-- Pins (#903): the items a user keeps at the top of a wallet's dashboard, in
-- its "Mine" band. Each user has their own in each wallet, at most six (the
-- service holds the cap). A pin names one account, budget line (its
-- category), goal or report; the first three go with what they point at, and
-- all of a user's pins in a wallet go when they leave it. A report is not a
-- row: it is the Reports page's query string.
CREATE TABLE dashboard_pins (
    id          INTEGER PRIMARY KEY,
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
