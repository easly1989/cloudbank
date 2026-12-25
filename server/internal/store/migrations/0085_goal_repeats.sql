-- Scheduled put-ins and take-outs on a goal (#966). The amount is signed like a
-- contribution. Occurrence n is start_date plus n intervals, so a repeat that
-- starts on the 31st returns to it after a short month; done counts the
-- occurrences already behind.
CREATE TABLE goal_repeats (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id       INTEGER NOT NULL REFERENCES goals (id) ON DELETE CASCADE,
    amount        INTEGER NOT NULL CHECK (amount <> 0),
    note          TEXT    NOT NULL DEFAULT '',
    unit          TEXT    NOT NULL CHECK (unit IN ('day', 'week', 'month', 'year')),
    every_n       INTEGER NOT NULL CHECK (every_n BETWEEN 1 AND 1000),
    start_date    TEXT    NOT NULL,
    done          INTEGER NOT NULL DEFAULT 0 CHECK (done >= 0),
    until_reached INTEGER NOT NULL DEFAULT 0 CHECK (until_reached IN (0, 1)),
    end_date      TEXT
);
CREATE INDEX idx_goal_repeats_goal ON goal_repeats (goal_id);

-- A movement added by a repeat.
ALTER TABLE goal_contributions ADD COLUMN scheduled INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER rev_goal_repeats_ins AFTER INSERT ON goal_repeats BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM goals WHERE id = NEW.goal_id); END;
CREATE TRIGGER rev_goal_repeats_upd AFTER UPDATE ON goal_repeats BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN ((SELECT wallet_id FROM goals WHERE id = OLD.goal_id), (SELECT wallet_id FROM goals WHERE id = NEW.goal_id)); END;
CREATE TRIGGER rev_goal_repeats_del AFTER DELETE ON goal_repeats BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = (SELECT wallet_id FROM goals WHERE id = OLD.goal_id); END;

CREATE TRIGGER sync_goal_repeats_ins AFTER INSERT ON goal_repeats WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goal_repeats', NEW.id, (SELECT wallet_id FROM goals WHERE id = NEW.goal_id), 1, 0); END;
CREATE TRIGGER sync_goal_repeats_upd AFTER UPDATE ON goal_repeats WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goal_repeats', NEW.id, (SELECT wallet_id FROM goals WHERE id = NEW.goal_id), 0, 0); END;
CREATE TRIGGER sync_goal_repeats_del AFTER DELETE ON goal_repeats WHEN (SELECT linked FROM sync_state) = 1 BEGIN INSERT INTO sync_record (tbl, row_id, wallet_id, created, deleted) VALUES ('goal_repeats', OLD.id, (SELECT wallet_id FROM goals WHERE id = OLD.goal_id), 0, 1); END;
