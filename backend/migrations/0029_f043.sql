-- F043 (+ F044): a private per-user play history, and per-target post indexes for the game and
-- collection Posts sections (docs/ARCHITECTURE.md § F043 additions).

-- 1. F043: the latest play per (user, game). Separate from play_events, so removing history
--    never changes plays, stats or trending.
CREATE TABLE play_history (
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id        TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    last_played_at TEXT NOT NULL,                                        -- RFC3339 millis Z
    PRIMARY KEY (user_id, game_id)
);
CREATE INDEX idx_play_history_user_last ON play_history(user_id, last_played_at DESC, game_id);
CREATE INDEX idx_play_history_game ON play_history(game_id);           -- game-delete cascade

-- 2. Backfill from signed-in plays (anonymous rows and rows of deleted accounts have user_id NULL).
INSERT INTO play_history (user_id, game_id, last_played_at)
SELECT user_id, game_id, MAX(created_at) FROM play_events
WHERE user_id IS NOT NULL
GROUP BY user_id, game_id;

-- 3. F044: newest-first post lists per attached game / collection. These replace the F030
--    single-column partial indexes, which they cover (including the ON DELETE SET NULL lookups).
CREATE INDEX idx_posts_game_created ON posts(game_id, created_at DESC, id) WHERE game_id IS NOT NULL;
CREATE INDEX idx_posts_collection_created ON posts(collection_id, created_at DESC, id) WHERE collection_id IS NOT NULL;
DROP INDEX idx_posts_game;
DROP INDEX idx_posts_collection;
