-- Review 18 L1: the Saved posts list pages by a per-user keyset, (created_at DESC, post_id DESC) within the user,
-- and its cursor encodes the last item's (savedAt, post id), both the caller's own data. The old cursor was the global
-- post_saves rowid, which showed site-wide save volume. A save's created_at is stamped strictly after the user's
-- newest save (`saved_posts::save_post`), so that order is the save order; post_id only breaks ties in older rows.
-- This index serves the list (an index range, no sort), the cap count and the newest-save read, so the (user_id, id)
-- index is dropped.
CREATE INDEX idx_post_saves_user_created ON post_saves(user_id, created_at, post_id);
DROP INDEX idx_post_saves_user_id;
