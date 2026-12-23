-- F047: curated home picks (docs/ARCHITECTURE.md § F051 + F047 additions).

-- Up to 4 admin-chosen games for the home page's Featured block, one row per game, in place order. Replaced as a whole by
-- PUT /api/admin/home-picks (kept ids keep picked_at/picked_by). Unpublished games stay saved and are hidden at read time;
-- deleting the game deletes the row; deleting the picking admin keeps it with picked_by NULL (at most 4 rows, so the
-- SET NULL action needs no index on picked_by).
CREATE TABLE home_picks (
    game_id   TEXT PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,  -- sqlite_autoindex_home_picks_1: the game-delete cascade
    position  INTEGER NOT NULL CHECK (position BETWEEN 0 AND 3),         -- 0 = first place
    picked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    picked_at TEXT NOT NULL                                              -- RFC3339 millis Z
);
-- One game per place, and the place-ordered read.
CREATE UNIQUE INDEX idx_home_picks_position ON home_picks(position);
