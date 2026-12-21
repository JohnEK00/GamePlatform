-- F040 (+ F042b): post mutes and hearts on post replies (docs/ARCHITECTURE.md § F040 additions).

-- 1. Post mutes. A separate table: notification_mutes.game_id is NOT NULL and backs every F018
--    statement. The primary key (sqlite_autoindex_post_mutes_1) serves the write-path check and the cap count.
CREATE TABLE post_mutes (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,                                                    -- RFC3339 millis Z
    PRIMARY KEY (user_id, post_id)
);
CREATE INDEX idx_post_mutes_user_created ON post_mutes(user_id, created_at DESC, post_id DESC);   -- the list
CREATE INDEX idx_post_mutes_post         ON post_mutes(post_id);                                  -- post-delete cascade

-- 2. Reply hearts (one per user and reply). The counter is maintained by the triggers below; never
--    write it directly, and never use INSERT OR REPLACE (its implicit delete skips the trigger).
ALTER TABLE post_replies ADD COLUMN hearts INTEGER NOT NULL DEFAULT 0;
CREATE TABLE post_reply_hearts (
    reply_id   TEXT NOT NULL REFERENCES post_replies(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,                                                    -- RFC3339 millis Z
    PRIMARY KEY (reply_id, user_id)
);
CREATE INDEX idx_post_reply_hearts_user ON post_reply_hearts(user_id);           -- user-delete cascade
CREATE TRIGGER trg_post_reply_hearts_insert AFTER INSERT ON post_reply_hearts
BEGIN
    UPDATE post_replies SET hearts = hearts + 1 WHERE id = NEW.reply_id;
END;
CREATE TRIGGER trg_post_reply_hearts_delete AFTER DELETE ON post_reply_hearts
BEGIN
    UPDATE post_replies SET hearts = hearts - 1 WHERE id = OLD.reply_id;
END;
