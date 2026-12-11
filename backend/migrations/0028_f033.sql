-- F033: a denormalised follower count on users, so people search ranks by followers without a
-- COUNT per matching user (docs/ARCHITECTURE.md § F033 additions).

-- 1. The counter, backfilled from follows.
ALTER TABLE users ADD COLUMN followers_count INTEGER NOT NULL DEFAULT 0;
UPDATE users SET followers_count = (SELECT COUNT(*) FROM follows f WHERE f.followee_id = users.id);

-- 2. Maintained by triggers on every insert/delete of a follow. They also fire for FK cascades
--    (deleting the follower's account); a cascade from the followee's own deletion updates no
--    row. The app never uses INSERT OR REPLACE on follows (its insert is ON CONFLICT DO NOTHING,
--    which fires no trigger when nothing is inserted).
CREATE TRIGGER trg_follows_insert AFTER INSERT ON follows
BEGIN
    UPDATE users SET followers_count = followers_count + 1 WHERE id = NEW.followee_id;
END;
CREATE TRIGGER trg_follows_delete AFTER DELETE ON follows
BEGIN
    UPDATE users SET followers_count = followers_count - 1 WHERE id = OLD.followee_id;
END;
