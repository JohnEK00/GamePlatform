-- F055 + F057: saved posts and comment edits (docs/ARCHITECTURE.md § F055 additions and § F057 additions).

-- 1. F055: one row per (user, saved post). The INTEGER PRIMARY KEY is the save order and the list cursor: a post that is
--    unsaved and saved again gets a new row and moves to the top. At most 1000 rows per user (checked in Rust).
CREATE TABLE post_saves (
    id         INTEGER PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,                                       -- RFC3339 millis Z
    UNIQUE (user_id, post_id)                                       -- sqlite_autoindex_post_saves_1: Post.saved probes, user-delete cascade
);
CREATE INDEX idx_post_saves_user_id ON post_saves(user_id, id);     -- the Saved posts list (newest first) and the cap count
CREATE INDEX idx_post_saves_post    ON post_saves(post_id);         -- post-delete cascade

-- 2. F057: the last edit that changed a comment's text (RFC3339 millis Z); NULL = never edited. Read with the row, never
--    filtered or sorted on, so no index.
ALTER TABLE comments ADD COLUMN edited_at TEXT;
