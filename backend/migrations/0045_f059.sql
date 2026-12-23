-- F059: follow tags (docs/ARCHITECTURE.md § F059 additions).

-- 1. The tags a user follows. Private: read only by its owner (Settings, the feed). At most 50 per user, enforced by
--    the guarded insert in routes/tag_follows.rs. Removed with the user.
CREATE TABLE followed_tags (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tag        TEXT NOT NULL CHECK (length(tag) BETWEEN 2 AND 24 AND tag = lower(tag)),
    created_at TEXT NOT NULL,                                       -- RFC3339 millis Z
    PRIMARY KEY (user_id, tag)                                      -- sqlite_autoindex_followed_tags_1: feed list, cap count, toggles
);

-- 2. One row per (feed event, tag) for the events a followed tag can bring into the feed: postCreated (the post's
--    post_tags, kept in sync on edit) and gamePublished (the game's game_tags at first publish). Written by
--    src/activity.rs and src/hashtags.rs; removed with the event. kind, actor_id and game_id copy the event's
--    columns (which never change), so the feed's per-tag scan reads idx_tag_activity_tag_id only.
--    NOTE: activity_events is now referenced. A future rebuild of activity_events must rebuild this table too
--    (dropping the parent with foreign keys on deletes every row here).
CREATE TABLE tag_activity (
    activity_id INTEGER NOT NULL REFERENCES activity_events(id) ON DELETE CASCADE,
    tag         TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('postCreated', 'gamePublished')),
    actor_id    TEXT NOT NULL,
    game_id     TEXT,                                               -- gamePublished only
    PRIMARY KEY (activity_id, tag)                                  -- sqlite_autoindex_tag_activity_1: cascade, edit sync
);
-- The feed's per-tag scan (newest event first, below the cursor), covering.
CREATE INDEX idx_tag_activity_tag_id ON tag_activity(tag, activity_id DESC, kind, actor_id, game_id);

-- 3. Backfill from the existing events.
INSERT OR IGNORE INTO tag_activity (activity_id, tag, kind, actor_id, game_id)
SELECT e.id, pt.tag, 'postCreated', e.actor_id, NULL
FROM activity_events e JOIN post_tags pt ON pt.post_id = e.post_id
WHERE e.kind = 'postCreated' AND e.post_id IS NOT NULL;
INSERT OR IGNORE INTO tag_activity (activity_id, tag, kind, actor_id, game_id)
SELECT e.id, gt.tag, 'gamePublished', e.actor_id, e.game_id
FROM activity_events e JOIN game_tags gt ON gt.game_id = e.game_id
WHERE e.kind = 'gamePublished';
