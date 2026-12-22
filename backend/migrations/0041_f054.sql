-- F054: #tags in posts (docs/ARCHITECTURE.md § F054 additions).

-- 1. One row per (post, distinct tag) for the first 5 distinct #tags of the post's body (src/hashtags.rs parse). Written
--    in the post's create transaction, replaced in its edit transaction, and filled for older posts by the one-time
--    startup backfill; removed by cascade. created_at is a copy of the post's created_at, which never changes, so an
--    edit never moves a post on a tag page. Replies are never stored.
CREATE TABLE post_tags (
    post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    tag        TEXT NOT NULL CHECK (length(tag) BETWEEN 2 AND 24 AND tag = lower(tag)),
    created_at TEXT NOT NULL,                                       -- the post's created_at, RFC3339 millis Z
    PRIMARY KEY (post_id, tag)                                      -- sqlite_autoindex_post_tags_1: edit clear, post-delete cascade
);
-- The tag page's Posts list (newest post first, read backwards), covering.
CREATE INDEX idx_post_tags_tag_created ON post_tags(tag, created_at, post_id);

-- 2. One-time startup jobs that have finished. F054 writes the row 'f054_post_tags'.
CREATE TABLE backfills (
    name    TEXT PRIMARY KEY,
    done_at TEXT NOT NULL                                           -- RFC3339 millis Z
);
