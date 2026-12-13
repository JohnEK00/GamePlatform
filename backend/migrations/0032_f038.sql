-- F038 (+ F039): images in posts (docs/ARCHITECTURE.md § F038 additions).

-- 1. Uploaded post images. A row is pending (post_id and position NULL) from the upload until
--    POST /api/posts attaches it. Pending rows expire 24 hours after upload and are swept.
CREATE TABLE post_images (
    id          TEXT PRIMARY KEY,                                  -- UUID v4; also the file stem
    uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id     TEXT REFERENCES posts(id) ON DELETE CASCADE,       -- NULL while pending
    position    INTEGER,                                           -- 0-3 once attached; NULL while pending
    ext         TEXT NOT NULL,                                     -- 'png' | 'jpg' (the full image)
    width       INTEGER NOT NULL,                                  -- of the stored full image
    height      INTEGER NOT NULL,
    bytes       INTEGER NOT NULL,                                  -- size of the stored full image
    alt         TEXT NOT NULL DEFAULT '',                          -- set when attached; 0-400 code points
    created_at  TEXT NOT NULL,                                     -- RFC3339 millis Z (upload time)
    CHECK ((post_id IS NULL) = (position IS NULL)),
    CHECK (position IS NULL OR position BETWEEN 0 AND 3)
);
-- 2. A post's images in order: read assembly, previews, report rows, remove_post and the
--    ON DELETE CASCADE from posts. NULLs are distinct in a UNIQUE index, so pending rows never collide.
CREATE UNIQUE INDEX idx_post_images_post_pos ON post_images(post_id, position);
-- 3. The per-uploader pending cap (8) and its guarded insert.
CREATE INDEX idx_post_images_pending ON post_images(uploader_id, created_at) WHERE post_id IS NULL;
-- 4. Expired pending uploads, oldest first (the sweep on upload and at startup).
CREATE INDEX idx_post_images_expiry ON post_images(created_at) WHERE post_id IS NULL;
