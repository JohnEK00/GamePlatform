-- F061 + F063 (docs/ARCHITECTURE.md § F061 + F063 additions).

-- 1. F061: the homePicked kind's switch. No row = everything on, as before.
ALTER TABLE notification_settings ADD COLUMN home_picks INTEGER NOT NULL DEFAULT 1 CHECK (home_picks IN (0, 1));

-- 2. F063: the highest activity event id any pre-F063 response could have contained (activity_events is
--    AUTOINCREMENT, so sqlite_sequence holds the highest id ever issued, deleted rows included). routes/feed.rs
--    clamps a legacy decimal cursor to max_event_id + 1, so it can only reach events that older servers already
--    exposed as decimal ids. Dropped with the legacy branch in a later cleanup round.
CREATE TABLE feed_legacy_cursor (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    max_event_id INTEGER NOT NULL
);
INSERT INTO feed_legacy_cursor (id, max_event_id)
SELECT 1, MAX(COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'activity_events'), 0),
              COALESCE((SELECT MAX(id) FROM activity_events), 0));
