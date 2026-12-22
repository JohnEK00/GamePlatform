// F055: the pure helpers and texts of savedPosts.ts. ASCII only.
import { describe, expect, it } from "vitest";
import {
  isValidSavedPost,
  POST_SAVED_TOAST,
  POST_UNSAVED_TOAST,
  SAVE_ERROR_TITLE,
  SAVE_POST_TEXT,
  SAVE_UNDO_ACTION,
  SAVED_HELP_ANSWER,
  SAVED_HELP_QUESTION,
  SAVED_POSTS_DESCRIPTION,
  SAVED_POSTS_EMPTY_ACTION,
  SAVED_POSTS_EMPTY_BODY,
  SAVED_POSTS_EMPTY_ICON,
  SAVED_POSTS_EMPTY_TITLE,
  SAVED_POSTS_LOAD_MORE_ERROR,
  SAVED_POSTS_LOADING,
  SAVED_POSTS_PATH,
  SAVED_POSTS_PER_PAGE,
  SAVED_POSTS_TITLE,
  SAVED_POSTS_UNREADABLE,
  savePostLabel,
  UNSAVE_ERROR_TITLE,
  UNSAVE_POST_TEXT,
  VIEW_SAVED_POSTS_ACTION,
} from "../savedPosts";
import * as ui from "../index";
import { post } from "./postFixtures";

const MORE = String.fromCodePoint(0x22ef);

describe("savedPosts.ts (F055)", () => {
  it("path and page size", () => {
    expect(SAVED_POSTS_PATH).toBe("/me/saved");
    expect(SAVED_POSTS_PER_PAGE).toBe(20);
  });

  it("menu texts and savePostLabel", () => {
    expect(SAVE_POST_TEXT).toBe("Save post");
    expect(UNSAVE_POST_TEXT).toBe("Unsave post");
    expect(savePostLabel(false, "Kai")).toBe("Save post by Kai");
    expect(savePostLabel(true, "Kai")).toBe("Unsave post by Kai");
  });

  it("toast and error texts (section 0.8)", () => {
    expect(POST_SAVED_TOAST).toBe("Post saved");
    expect(POST_UNSAVED_TOAST).toBe("Removed from saved posts");
    expect(VIEW_SAVED_POSTS_ACTION).toBe("View saved posts");
    expect(SAVE_UNDO_ACTION).toBe("Undo");
    expect(SAVE_ERROR_TITLE).toBe("Couldn't save the post");
    expect(UNSAVE_ERROR_TITLE).toBe("Couldn't remove the post from saved posts");
  });

  it("page texts (section 0.9)", () => {
    expect(SAVED_POSTS_TITLE).toBe("Saved posts");
    expect(SAVED_POSTS_DESCRIPTION).toBe("Posts you saved, newest first. Only you can see this list.");
    expect(SAVED_POSTS_LOADING).toBe("Loading saved posts");
    expect(SAVED_POSTS_LOAD_MORE_ERROR).toBe("Couldn't load more posts.");
    expect(SAVED_POSTS_UNREADABLE).toBe("Couldn't read your saved posts.");
    expect(SAVED_POSTS_EMPTY_ICON).toBe(String.fromCodePoint(0x1f516));
    expect(SAVED_POSTS_EMPTY_TITLE).toBe("No saved posts yet");
    expect(SAVED_POSTS_EMPTY_BODY).toBe(`Save a post from its More actions menu (${MORE}) to read it here later.`);
    expect(SAVED_POSTS_EMPTY_ACTION).toBe("Go to your feed");
  });

  it("Help texts (section 0.12)", () => {
    expect(SAVED_HELP_QUESTION).toBe("How do I save a post for later?");
    expect(SAVED_HELP_ANSWER).toBe(
      `Open the More actions menu (${MORE}) on a post and choose Save post. Find your saved posts under Saved posts in your account menu, newest first. Only you can see them, and the author isn't told. Choose Unsave post to remove one. You can save up to 1,000 posts.`,
    );
  });

  it("isValidSavedPost", () => {
    expect(isValidSavedPost({ post: post("p1"), savedAt: "2026-12-20T10:00:00.000Z" })).toBe(true);
    expect(isValidSavedPost({ post: post("p1") })).toBe(false);
    expect(isValidSavedPost({ post: post("p1"), savedAt: 5 })).toBe(false);
    expect(isValidSavedPost({ post: { id: "p1" }, savedAt: "2026-12-20T10:00:00.000Z" })).toBe(false);
    expect(isValidSavedPost({ savedAt: "2026-12-20T10:00:00.000Z" })).toBe(false);
    expect(isValidSavedPost(null)).toBe(false);
    expect(isValidSavedPost("x")).toBe(false);
  });

  it("exports (the desktop tests gate on them)", () => {
    for (const name of ["SavedPostsPage", "CommentEditForm", "useSaveToggle", "isValidSavedPost", "SAVED_POSTS_PATH", "COMMENT_UPDATED_TOAST", "savePostLabel"])
      expect(name in ui).toBe(true);
  });
});
