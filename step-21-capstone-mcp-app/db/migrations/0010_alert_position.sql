-- 0010: each alert gets a place in its company's list of news (NOTES.md, decision 23).
--
-- An app that asks "what is new since place 7?" (events/poll) must never miss
-- something. A time can't promise that: two changes at the same moment may be
-- saved in the other order. The place is given out under the company's lock,
-- which every change to the stock holds until it is saved.
--
-- An alert that comes back before it was read keeps its number and gets a new
-- place, because it is news again.
--
-- It is empty for alerts made before this migration, and by the version that
-- still runs until the next deploy. Nobody misses them: an app hears about what
-- happens after it starts to ask, and the inbox shows every alert.
ALTER TABLE alerts ADD COLUMN position integer CHECK (position > 0);
CREATE UNIQUE INDEX alerts_position_idx ON alerts (org_id, position);

GRANT INSERT (position), UPDATE (position) ON alerts TO stockroom_connector;
