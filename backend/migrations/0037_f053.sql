-- F053: edit posts and replies (docs/ARCHITECTURE.md § F053 additions).

-- 1. The last edit that changed something (RFC3339 millis Z); NULL = never edited. Read with the row, never
--    filtered or sorted on, so no index.
ALTER TABLE posts        ADD COLUMN edited_at TEXT;
ALTER TABLE post_replies ADD COLUMN edited_at TEXT;

-- 2. The whole reported body at report time, for 'post' and 'postReply' reports; NULL for other types and for
--    reports created before F053. target_preview (140 code points) is unchanged.
ALTER TABLE reports ADD COLUMN target_text TEXT;
