-- F062: opaque notification ids (docs/ARCHITECTURE.md § F058 + F062 additions).

-- 1. The public id: 24 lowercase hex characters (96 random bits). The API's Notification.id and the list keyset's
--    tie-break. Internals (notification_events, dedupe, retraction, prune batches) keep using the rowid.
ALTER TABLE notifications ADD COLUMN public_id TEXT;
UPDATE notifications SET public_id = lower(hex(randomblob(12)));
CREATE UNIQUE INDEX idx_notifications_public_id ON notifications(public_id);   -- mark-read by id; uniqueness

-- 2. Backstop for writers that don't set it (test fixtures, seed, future code). The production inserts
--    (insert_sql, the gamePublished fan-out) set public_id themselves, so this never fires for them.
CREATE TRIGGER notifications_public_id_ai AFTER INSERT ON notifications
WHEN NEW.public_id IS NULL
BEGIN
    UPDATE notifications SET public_id = lower(hex(randomblob(12))) WHERE id = NEW.id;
END;

-- 3. The list order's tie-break becomes the public id. Same index name, so every INDEXED BY stays valid
--    (notifications_page_sql, blocks::PURGE_EVENTS_SQL, the prune cap read).
DROP INDEX idx_notifications_recipient_updated;
CREATE INDEX idx_notifications_recipient_updated ON notifications(recipient_id, updated_at DESC, public_id DESC);
