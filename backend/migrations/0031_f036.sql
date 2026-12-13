-- F036 (+ F045): tag pages and pinned posts (docs/ARCHITECTURE.md § F036 additions).

-- 1. F045: at most one pinned post per author. NULL = not pinned; otherwise RFC3339 millis Z.
ALTER TABLE posts ADD COLUMN pinned_at TEXT;
CREATE UNIQUE INDEX idx_posts_author_pinned ON posts(author_id) WHERE pinned_at IS NOT NULL;

-- 2. F036: the collections that contain a game, covering (game_id -> collection_id) for the tag
--    page's collections list. It replaces the F008 single-column index, which it covers (the
--    game page shelf, its count and the game-delete cascade).
CREATE INDEX idx_collection_games_game_coll ON collection_games(game_id, collection_id);
DROP INDEX idx_collection_games_game;
