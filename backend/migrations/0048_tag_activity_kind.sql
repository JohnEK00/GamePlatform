-- Review 20 M1 (docs/ARCHITECTURE.md § Feed cost round, "Games tab"): one partial index added, no data change.
-- 0047 is reserved by the F061 + F063 round (docs/features/F061-staff-pick-notifications-and-opaque-feed-ids.md).

-- The feed's per-tag scan when only gamePublished is requested (the Games tab). idx_tag_activity_tag_id has kind after
-- activity_id, so a game-only arm walked every postCreated row of its tag below the cursor before it found a game.
-- This index holds only the gamePublished rows, newest first per tag, covering (kind is the index's WHERE constant),
-- so routes::feed::feed_tag_games_sql reads only the tag's game rows. postCreated and mixed requests keep
-- idx_tag_activity_tag_id unchanged.
CREATE INDEX idx_tag_activity_game ON tag_activity(tag, activity_id DESC, actor_id, game_id) WHERE kind = 'gamePublished';
