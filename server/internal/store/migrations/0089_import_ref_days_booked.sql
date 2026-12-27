-- Whether the movement of a kept day had booked. One still pending can book on
-- another day, so the sync may also look for its transaction by that one's own
-- date (FindEBRekeyCandidates). Not known counts as booked, and so does the day
-- of a transaction reconciled before its bank row came: the worst is then a
-- double, never a payment left out.
ALTER TABLE import_ref_days ADD COLUMN booked INTEGER NOT NULL DEFAULT 1;
