// F055 section 0.8: the optimistic Save post / Unsave post toggle (the F018 useMuteToggle pattern). ASCII-only.
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Post } from "../api/types";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import {
  POST_SAVED_TOAST,
  POST_UNSAVED_TOAST,
  SAVE_ERROR_TITLE,
  SAVE_UNDO_ACTION,
  SAVED_POSTS_PATH,
  UNSAVE_ERROR_TITLE,
  VIEW_SAVED_POSTS_ACTION,
} from "../savedPosts";
import { errorMessage } from "../util";

export type SaveToggleOptions = {
  /** Called after the server confirmed a change (and after an Undo), before the toast. */
  onChange?: (post: Post, saved: boolean) => void;
};

export type SaveToggle = {
  /** The viewer's save of the post; undefined when the server doesn't send `saved` (no menu entry). */
  saved: boolean | undefined;
  /** Optimistic: flips `saved` at once, then PUT / DELETE `/api/posts/{id}/save`. Only the newest call is applied. */
  toggle: (next: boolean) => Promise<void>;
};

/**
 * One post's save state. `saved` starts as `post.saved`; a new post id or a new server value replaces it and drops
 * in-flight responses. A confirmed save shows `Post saved` (with `View saved posts` unless already on the Saved posts
 * page); a confirmed unsave shows `Removed from saved posts` with an `Undo` that still works after the card unmounted.
 */
export function useSaveToggle(post: Post, opts: SaveToggleOptions = {}): SaveToggle {
  const api = useApi();
  const toast = useToast();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const initial = typeof post.saved === "boolean" ? post.saved : undefined;
  const [saved, setSaved] = useState<boolean | undefined>(initial);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const seq = useRef(0);
  const alive = useRef(true);
  // The latest values, read by callbacks that outlive a render (and Undo, which may outlive the hook).
  const postRef = useRef(post);
  postRef.current = post;
  const onChangeRef = useRef(opts.onChange);
  onChangeRef.current = opts.onChange;
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // A different post or a fresh server value replaces local state (and drops in-flight responses).
  useEffect(() => {
    seq.current++;
    setSaved(initial);
  }, [post.id, initial]);

  const showSaved = useCallback(
    (withAction: boolean) => {
      const action =
        withAction && pathRef.current !== SAVED_POSTS_PATH
          ? { label: VIEW_SAVED_POSTS_ACTION, onClick: () => navigate(SAVED_POSTS_PATH) }
          : undefined;
      toast.show({ kind: "success", title: POST_SAVED_TOAST, action });
    },
    [navigate, toast],
  );

  /** Section 0.8: Undo saves again, directly through the client, and never sets state on an unmounted hook. */
  const makeUndo = useCallback(
    (target: Post, onChange: SaveToggleOptions["onChange"]) => () => {
      if (alive.current) {
        seq.current++;
        setSaved(true);
      }
      api.savePost(target.id).then(
        () => {
          onChange?.(target, true);
          showSaved(false);
        },
        (e: unknown) => {
          if (alive.current && postRef.current.id === target.id) setSaved(false);
          toast.error(SAVE_ERROR_TITLE, errorMessage(e));
        },
      );
    },
    [api, showSaved, toast],
  );

  const toggle = useCallback(
    async (next: boolean) => {
      const target = postRef.current;
      const s = ++seq.current;
      const before = savedRef.current;
      setSaved(next);
      try {
        const r = next ? await api.savePost(target.id) : await api.unsavePost(target.id);
        if (s !== seq.current || !alive.current) return;
        const now = r && typeof r.saved === "boolean" ? r.saved : next;
        setSaved(now);
        const onChange = onChangeRef.current;
        onChange?.(target, now);
        if (now) showSaved(true);
        else toast.show({ kind: "success", title: POST_UNSAVED_TOAST, action: { label: SAVE_UNDO_ACTION, onClick: makeUndo(target, onChange) } });
      } catch (e) {
        if (s !== seq.current || !alive.current) return;
        setSaved(before);
        toast.error(next ? SAVE_ERROR_TITLE : UNSAVE_ERROR_TITLE, errorMessage(e));
      }
    },
    [api, makeUndo, showSaved, toast],
  );

  return { saved, toggle };
}
