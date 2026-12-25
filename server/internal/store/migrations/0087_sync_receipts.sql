-- What the server remembers of the requests a phone recorded offline and sent
-- later (#986), so that each runs once. A receipt is written in the transaction
-- of what the request did. It stays until the phone says that it has the answer
-- and names none of its own numbers any more, is unlinked, or goes with its
-- user: a phone that comes back after months still gets the answers it missed.
CREATE TABLE sync_receipts (
    phone_id     INTEGER NOT NULL REFERENCES linked_phones (id) ON DELETE CASCADE,
    request_id   TEXT    NOT NULL,
    -- SHA-256 of the request: another one with the same id is refused.
    request_hash TEXT    NOT NULL,
    answer       TEXT    NOT NULL,
    -- What it wrote has seq_from < seq <= seq_to in sync_changes: the phone's own
    -- writes do not count as changes it has to ask for first.
    seq_from     INTEGER NOT NULL,
    seq_to       INTEGER NOT NULL,
    -- What names it for its undo, on the phone and here: a merge of transactions
    -- by its token, a cleanup of payees by when it was made.
    phone_token  TEXT,
    server_token TEXT,
    PRIMARY KEY (phone_id, request_id)
);
CREATE INDEX idx_sync_receipts_seq ON sync_receipts (phone_id, seq_to);

-- Which row each of a phone's own numbers became. Every phone counts from the
-- same number, so they mean something only together with the phone.
CREATE TABLE sync_aliases (
    phone_id   INTEGER NOT NULL,
    tbl        TEXT    NOT NULL,
    phone_row  INTEGER NOT NULL,
    server_row INTEGER NOT NULL,
    -- 1 when the row was here before the phone's: others use it, so what the
    -- phone did to end its own ends nothing here.
    adopted    INTEGER NOT NULL,
    request_id TEXT    NOT NULL,
    PRIMARY KEY (phone_id, tbl, phone_row),
    FOREIGN KEY (phone_id, request_id) REFERENCES sync_receipts (phone_id, request_id) ON DELETE CASCADE
);
CREATE INDEX idx_sync_aliases_request ON sync_aliases (phone_id, request_id);

-- An unlinked phone keeps its row (0084) and never sends anything again.
CREATE TRIGGER linked_phones_unlinked AFTER UPDATE OF unlinked_at ON linked_phones WHEN NEW.unlinked_at IS NOT NULL BEGIN
    DELETE FROM sync_receipts WHERE phone_id = NEW.id;
END;
