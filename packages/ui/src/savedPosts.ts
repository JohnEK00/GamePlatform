// F055: pure helpers and texts for saved posts (the Save post menu entry, useSaveToggle, /me/saved). No React, no I/O.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import type { SavedPost } from "./api/types";
import { MORE_ACTIONS_GLYPH } from "./itemMenu";
import { isValidPost } from "./posts";

/** The Saved posts page (section 0.9). */
export const SAVED_POSTS_PATH = "/me/saved";
/** Items per `GET /api/users/me/saved-posts` request (the server's default). */
export const SAVED_POSTS_PER_PAGE = 20;

// ---------- The menu entry (section 0.7) ----------

export const SAVE_POST_TEXT = "Save post";
export const UNSAVE_POST_TEXT = "Unsave post";

/** The entry's aria-label: `Save post by {name}` / `Unsave post by {name}`. */
export function savePostLabel(saved: boolean, name: string): string {
  return `${saved ? UNSAVE_POST_TEXT : SAVE_POST_TEXT} by ${name}`;
}

// ---------- Toasts (section 0.8) ----------

export const POST_SAVED_TOAST = "Post saved";
export const POST_UNSAVED_TOAST = "Removed from saved posts";
/** The `Post saved` toast's action (absent on the Saved posts page itself). */
export const VIEW_SAVED_POSTS_ACTION = "View saved posts";
export const SAVE_UNDO_ACTION = "Undo";
export const SAVE_ERROR_TITLE = "Couldn't save the post";
export const UNSAVE_ERROR_TITLE = "Couldn't remove the post from saved posts";

// ---------- The page (section 0.9) ----------

export const SAVED_POSTS_TITLE = "Saved posts";
export const SAVED_POSTS_DESCRIPTION = "Posts you saved, newest first. Only you can see this list.";
export const SAVED_POSTS_LOADING = "Loading saved posts";
export const SAVED_POSTS_LOAD_MORE_ERROR = "Couldn't load more posts.";
export const SAVED_POSTS_UNREADABLE = "Couldn't read your saved posts.";
/** The empty state's icon: U+1F516 (bookmark). */
export const SAVED_POSTS_EMPTY_ICON = String.fromCodePoint(0x1f516);
export const SAVED_POSTS_EMPTY_TITLE = "No saved posts yet";
export const SAVED_POSTS_EMPTY_BODY = `Save a post from its More actions menu (${MORE_ACTIONS_GLYPH}) to read it here later.`;
export const SAVED_POSTS_EMPTY_ACTION = "Go to your feed";

/** A usable list item: an object with a valid `post` (see `isValidPost`) and a string `savedAt`. */
export function isValidSavedPost(x: unknown): x is SavedPost {
  if (!x || typeof x !== "object") return false;
  const it = x as Record<string, unknown>;
  return typeof it.savedAt === "string" && isValidPost(it.post);
}

// ---------- Help (topic `posts`, section 0.12) ----------

export const SAVED_HELP_QUESTION = "How do I save a post for later?";
export const SAVED_HELP_ANSWER = `Open the More actions menu (${MORE_ACTIONS_GLYPH}) on a post and choose Save post. Find your saved posts under Saved posts in your account menu, newest first. Only you can see them, and the author isn't told. Choose Unsave post to remove one. You can save up to 1,000 posts.`;
