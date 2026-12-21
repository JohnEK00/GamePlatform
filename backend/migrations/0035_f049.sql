-- F049 (+ F050, F052): FTS5 trigram candidate indexes for game and collection search, and the
-- feed's (actor, kind, id) index (docs/ARCHITECTURE.md § F049 additions).

-- 1. Candidate indexes. rowid = the base table's rowid. Regular FTS5 tables (they keep their own
--    copy of the text), so rows are updated and deleted by rowid alone. Search always re-checks
--    the base row with the original LIKE predicate; these tables only narrow the candidates.
CREATE VIRTUAL TABLE games_fts USING fts5(title, description, tags, tokenize = 'trigram case_sensitive 0');
CREATE VIRTUAL TABLE collections_fts USING fts5(title, description, tokenize = 'trigram case_sensitive 0');

-- 2. Backfill. games_fts.tags = the game's tags joined by one space in tag order ('' if none).
INSERT INTO games_fts (rowid, title, description, tags)
SELECT g.rowid, g.title, g.description,
       COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t WHERE t.game_id = g.id), '')
FROM games g;
INSERT INTO collections_fts (rowid, title, description)
SELECT c.rowid, c.title, c.description FROM collections c;

-- 3. Sync triggers (plays, ratings, updated_at, visibility and counters fire none of them).
CREATE TRIGGER games_fts_ai AFTER INSERT ON games BEGIN
  INSERT INTO games_fts (rowid, title, description, tags)
  VALUES (new.rowid, new.title, new.description,
          COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t WHERE t.game_id = new.id), ''));
END;
CREATE TRIGGER games_fts_au AFTER UPDATE OF title, description ON games BEGIN
  UPDATE games_fts SET title = new.title, description = new.description WHERE rowid = new.rowid;
END;
CREATE TRIGGER games_fts_ad AFTER DELETE ON games BEGIN
  DELETE FROM games_fts WHERE rowid = old.rowid;
END;
CREATE TRIGGER game_tags_fts_ai AFTER INSERT ON game_tags BEGIN
  UPDATE games_fts
  SET tags = COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t WHERE t.game_id = new.game_id), '')
  WHERE rowid = (SELECT g.rowid FROM games g WHERE g.id = new.game_id);
END;
CREATE TRIGGER game_tags_fts_ad AFTER DELETE ON game_tags BEGIN
  UPDATE games_fts
  SET tags = COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t WHERE t.game_id = old.game_id), '')
  WHERE rowid = (SELECT g.rowid FROM games g WHERE g.id = old.game_id);
END;
CREATE TRIGGER game_tags_fts_au AFTER UPDATE OF game_id, tag ON game_tags BEGIN
  UPDATE games_fts
  SET tags = COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t WHERE t.game_id = old.game_id), '')
  WHERE rowid = (SELECT g.rowid FROM games g WHERE g.id = old.game_id);
  UPDATE games_fts
  SET tags = COALESCE((SELECT group_concat(t.tag, ' ' ORDER BY t.tag) FROM game_tags t WHERE t.game_id = new.game_id), '')
  WHERE rowid = (SELECT g.rowid FROM games g WHERE g.id = new.game_id);
END;
CREATE TRIGGER collections_fts_ai AFTER INSERT ON collections BEGIN
  INSERT INTO collections_fts (rowid, title, description) VALUES (new.rowid, new.title, new.description);
END;
CREATE TRIGGER collections_fts_au AFTER UPDATE OF title, description ON collections BEGIN
  UPDATE collections_fts SET title = new.title, description = new.description WHERE rowid = new.rowid;
END;
CREATE TRIGGER collections_fts_ad AFTER DELETE ON collections BEGIN
  DELETE FROM collections_fts WHERE rowid = old.rowid;
END;

-- 4. F052: the feed's followed-actor branches seek (actor, kind) ranges. The new index also serves
--    every actor_id-only lookup of the old one (the user-delete cascade, the coalescing deletes).
CREATE INDEX idx_activity_actor_kind_id ON activity_events(actor_id, kind, id DESC);
DROP INDEX idx_activity_actor_id;
