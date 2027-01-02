-- The changes that the Android app sent with a number of their own, and the
-- answer to each (#1098). The app asks again when an answer was lost, and must
-- not make a second row. Written in the transaction of what the change did.
-- sync_receipts does the same for a linked phone, and needs one.
CREATE TABLE numbered_saves (
    seq    INTEGER PRIMARY KEY AUTOINCREMENT,
    number TEXT    NOT NULL UNIQUE,
    -- SHA-256 of the request: another one with the same number is refused.
    hash   TEXT    NOT NULL,
    status INTEGER NOT NULL,
    answer TEXT    NOT NULL
);
