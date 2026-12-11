-- Review 14 H1: a denormalised published-game count on collections, so the collections search
-- tests a column instead of running a correlated EXISTS (collection_games, then games) per
-- public collection. Same pattern as users.followers_count (0028_f033.sql).

-- 1. The counter, backfilled.
ALTER TABLE collections ADD COLUMN published_games INTEGER NOT NULL DEFAULT 0;
UPDATE collections SET published_games = (
    SELECT COUNT(*) FROM collection_games cg JOIN games g ON g.id = cg.game_id
    WHERE cg.collection_id = collections.id AND g.published = 1
);

-- 2. Maintained by triggers.
--  - Adding or removing a published game moves its collection's count. A removal that is a
--    cascade from the game's own deletion sees no game row any more (SQLite runs FK actions
--    after the parent row is gone) and changes nothing; trg_games_delete_collections below
--    already counted it. A cascade from the collection's deletion updates no row.
--  - Publishing or unpublishing a game moves every collection holding it.
--  - Deleting a published game (directly or by its owner's account deletion) decrements every
--    collection holding it, before the row and its collection_games rows go.
--  The app never uses INSERT OR REPLACE on collection_games; its inserts fire one trigger per
--  inserted row, and collection_games.game_id is never updated.
CREATE TRIGGER trg_collection_games_insert AFTER INSERT ON collection_games
WHEN (SELECT published FROM games WHERE id = NEW.game_id) = 1
BEGIN
    UPDATE collections SET published_games = published_games + 1 WHERE id = NEW.collection_id;
END;
CREATE TRIGGER trg_collection_games_delete AFTER DELETE ON collection_games
WHEN (SELECT published FROM games WHERE id = OLD.game_id) = 1
BEGIN
    UPDATE collections SET published_games = published_games - 1 WHERE id = OLD.collection_id;
END;
CREATE TRIGGER trg_games_published_collections AFTER UPDATE OF published ON games
WHEN (OLD.published = 1) <> (NEW.published = 1)
BEGIN
    UPDATE collections
    SET published_games = published_games + CASE WHEN NEW.published = 1 THEN 1 ELSE -1 END
    WHERE id IN (SELECT collection_id FROM collection_games WHERE game_id = NEW.id);
END;
CREATE TRIGGER trg_games_delete_collections BEFORE DELETE ON games
WHEN OLD.published = 1
BEGIN
    UPDATE collections SET published_games = published_games - 1
    WHERE id IN (SELECT collection_id FROM collection_games WHERE game_id = OLD.id);
END;
