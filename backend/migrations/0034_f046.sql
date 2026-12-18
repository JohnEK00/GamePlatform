-- F046: @mentions (docs/ARCHITECTURE.md § F046 additions). Rows are written once, in the item's
-- own transaction, and only ever removed by cascade (item or mentioned user deleted).

-- 1. Mentions per item type. The primary key (sqlite_autoindex_{table}_1) serves the per-page read
--    batch; position is the candidate's 0-4 index (first-appearance order). Never INSERT OR REPLACE.
CREATE TABLE post_mentions (
    post_id  TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
    PRIMARY KEY (post_id, user_id)
);
CREATE INDEX idx_post_mentions_user ON post_mentions(user_id);                 -- user-delete cascade

CREATE TABLE post_reply_mentions (
    reply_id TEXT NOT NULL REFERENCES post_replies(id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
    PRIMARY KEY (reply_id, user_id)
);
CREATE INDEX idx_post_reply_mentions_user ON post_reply_mentions(user_id);     -- user-delete cascade

CREATE TABLE comment_mentions (
    comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
    PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX idx_comment_mentions_user ON comment_mentions(user_id);           -- user-delete cascade

-- 2. The "mention" notification switch (no row = on).
ALTER TABLE notification_settings ADD COLUMN mentions INTEGER NOT NULL DEFAULT 1 CHECK (mentions IN (0, 1));
