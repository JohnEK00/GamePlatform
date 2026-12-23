-- Feed cost round (docs/ARCHITECTURE.md § Feed cost round): one index replaced, no data change.

-- The feed's followed-users branch walks each followed user's events newest first and filters them by kind
-- inside the index: one seek per followed user instead of one per (user, kind), and kind, game_id and post_id
-- are read from the index, so a postCreated, gamePublished, gameUpdated or personalBest row never reads the
-- table. It also serves every actor_id-only lookup of the index it replaces (the user-delete cascade).
CREATE INDEX idx_activity_actor_feed ON activity_events(actor_id, id DESC, kind, game_id, post_id);
DROP INDEX idx_activity_actor_kind_id;
