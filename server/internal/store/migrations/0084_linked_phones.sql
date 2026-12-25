-- Phones linked to a user (#980). credential_hash is the SHA-256 of the phone's
-- credential, which works only under /api/v1/app-sync/. An unlinked phone keeps
-- its row, so that the server can tell it to delete its copy.
CREATE TABLE linked_phones (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name            TEXT    NOT NULL,
    credential_hash TEXT    NOT NULL UNIQUE,
    created_at      TEXT    NOT NULL,
    last_seen_at    TEXT    NOT NULL,
    unlinked_at     TEXT
);
CREATE INDEX idx_linked_phones_user ON linked_phones (user_id);

-- Changes are recorded (sync_state.linked, 0083) from the first linked phone to
-- the last, whichever way it goes, its user's deletion included. When the last
-- goes, so do the recorded lines: a phone linked later starts from a full copy,
-- and lines from before a gap would tell it wrong things. seq only grows.
CREATE TRIGGER linked_phones_ins AFTER INSERT ON linked_phones WHEN NEW.unlinked_at IS NULL BEGIN
    UPDATE sync_state SET linked = 1;
END;
CREATE TRIGGER linked_phones_upd AFTER UPDATE OF unlinked_at ON linked_phones BEGIN
    UPDATE sync_state SET linked = EXISTS (SELECT 1 FROM linked_phones WHERE unlinked_at IS NULL);
END;
CREATE TRIGGER linked_phones_del AFTER DELETE ON linked_phones BEGIN
    UPDATE sync_state SET linked = EXISTS (SELECT 1 FROM linked_phones WHERE unlinked_at IS NULL);
END;
CREATE TRIGGER sync_state_unlinked AFTER UPDATE OF linked ON sync_state WHEN NEW.linked = 0 BEGIN
    DELETE FROM sync_changes;
END;
