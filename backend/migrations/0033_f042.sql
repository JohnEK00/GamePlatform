-- F042: block users (docs/ARCHITECTURE.md § F042 additions). Private: nothing outside the
-- blocker's own requests reads a row of another user.

-- 1. One row per (blocker, blocked). The primary key (sqlite_autoindex_user_blocks_1) answers
--    "did A block B" and the blocker's count. The app never uses INSERT OR REPLACE here.
CREATE TABLE user_blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,                                          -- RFC3339 millis Z
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
);
-- 2. The blocker's list, newest first (Settings and the ids endpoint), with no sort step.
CREATE INDEX idx_user_blocks_blocker_created ON user_blocks(blocker_id, created_at DESC, blocked_id);
-- 3. The other direction: "who blocked this user" (feed suggestions) and the blocked-side cascade.
CREATE INDEX idx_user_blocks_blocked ON user_blocks(blocked_id, blocker_id);
