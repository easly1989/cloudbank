-- Integrity marks (#958): a transaction the user said is fine for one problem
-- of the integrity check (a refund in an expense category, say). The check no
-- longer reports it for that problem and lists it as set aside instead. A mark
-- goes with its transaction. type is one of the check's problem types, held
-- by the integrity service.
CREATE TABLE integrity_ignored (
    wallet_id      INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
    type           TEXT    NOT NULL,
    PRIMARY KEY (transaction_id, type)
);

CREATE INDEX idx_integrity_ignored_wallet ON integrity_ignored (wallet_id);

CREATE TRIGGER rev_integrity_ignored_ins AFTER INSERT ON integrity_ignored BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = NEW.wallet_id; END;
CREATE TRIGGER rev_integrity_ignored_upd AFTER UPDATE ON integrity_ignored BEGIN UPDATE wallets SET revision = revision + 1 WHERE id IN (OLD.wallet_id, NEW.wallet_id); END;
CREATE TRIGGER rev_integrity_ignored_del AFTER DELETE ON integrity_ignored BEGIN UPDATE wallets SET revision = revision + 1 WHERE id = OLD.wallet_id; END;
