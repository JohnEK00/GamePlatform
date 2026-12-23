// F059 section 0.9: Settings -> Followed tags (`GET /api/users/me/followed-tags`, Unfollow per row).
// Note: this file is kept ASCII-only on purpose.
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import type { FollowedTag } from "../api/types";
import {
  FOLLOWED_TAGS_EMPTY,
  FOLLOWED_TAGS_ERROR,
  FOLLOWED_TAGS_INTRO,
  FOLLOWED_TAGS_LOADING,
  FOLLOWED_TAGS_SECTION_ID,
  FOLLOWED_TAGS_SEE_ALL,
  FOLLOWED_TAGS_TITLE,
  FOLLOWED_TAGS_TITLE_ID,
  followedTagsCountText,
  followTagLabel,
  UNFOLLOW_TAG_TEXT,
  unfollowedTagToast,
} from "../followedTags";
import { useToast } from "../context/toast";
import { TAGS_INDEX_PATH } from "../search";
import { tagPath } from "../tags";
import { formatDate } from "../util";
import { LoadError, Spinner } from "./common";
import { useFollowedTags } from "./FollowTag";

/** Where focus goes after the next render (DESIGN section 5.1, "Item removed from a list"). */
type PendingFocus = { kind: "heading" } | { kind: "row"; index: number };

/**
 * Settings -> Followed tags: newest follow first, a `{n} of 50 tags` line, and an Unfollow button per row (not
 * optimistic; the row goes when the server confirmed). Renders nothing without the store or against a server
 * without followed tags (404).
 */
export function FollowedTags() {
  const store = useFollowedTags();
  const toast = useToast();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);
  const busyRef = useRef(new Set<string>());
  const items = store?.items;

  // Applies a pending focus move once the list (or the heading alone) has rendered.
  useEffect(() => {
    const f = pendingFocus.current;
    if (!f) return;
    pendingFocus.current = null;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button.pf-followed-tags__unfollow");
    const n = buttons?.length ?? 0;
    if (f.kind === "row" && n > 0) buttons![Math.min(f.index, n - 1)].focus();
    else headingRef.current?.focus();
  }, [items]);

  if (!store || store.status === "unsupported") return null;

  const unfollow = async (t: FollowedTag) => {
    const tag = t.tag;
    if (busyRef.current.has(tag) || store.isPending(tag)) return;
    busyRef.current.add(tag);
    try {
      const index = store.items.findIndex((x) => x.tag === tag);
      const el = document.activeElement;
      const hadFocus = !!el && !!listRef.current?.contains(el);
      // Set before the request: the confirmed removal may render before `await` returns. The same index (the next
      // row), else the previous one, else the heading.
      const focus: PendingFocus | null = hadFocus && index >= 0 ? (store.items.length > 1 ? { kind: "row", index } : { kind: "heading" }) : null;
      pendingFocus.current = focus;
      const ok = await store.setFollowing(tag, false, { optimistic: false });
      if (!ok) {
        if (pendingFocus.current === focus) pendingFocus.current = null;
        return;
      }
      toast.success(unfollowedTagToast(tag));
    } finally {
      busyRef.current.delete(tag);
    }
  };

  const status = store.status;
  return (
    <section className="pf-panel pf-followed-tags" id={FOLLOWED_TAGS_SECTION_ID} aria-labelledby={FOLLOWED_TAGS_TITLE_ID}>
      <h2 className="pf-panel__title" id={FOLLOWED_TAGS_TITLE_ID} ref={headingRef} tabIndex={-1}>
        {FOLLOWED_TAGS_TITLE}
      </h2>
      <p className="pf-muted">{FOLLOWED_TAGS_INTRO}</p>
      {status === "error" ? (
        <LoadError message={FOLLOWED_TAGS_ERROR} onRetry={store.reload} />
      ) : status !== "ready" ? (
        <Spinner size={18} label={FOLLOWED_TAGS_LOADING} />
      ) : store.items.length === 0 ? (
        <p className="pf-muted">
          {FOLLOWED_TAGS_EMPTY} <Link to={TAGS_INDEX_PATH}>{FOLLOWED_TAGS_SEE_ALL}</Link>
        </p>
      ) : (
        <>
          <p className="pf-small pf-muted pf-followed-tags__count">{followedTagsCountText(store.items.length, store.max)}</p>
          <ul className="pf-followed-tags__list" ref={listRef}>
            {store.items.map((t) => (
              <li key={t.tag} className="pf-followed-tags__row" data-tag={t.tag}>
                <Link to={tagPath(t.tag)} className="pf-followed-tags__tag">
                  {`#${t.tag}`}
                </Link>
                <span className="pf-small pf-muted">
                  Followed <time dateTime={t.followedAt}>{formatDate(t.followedAt)}</time>
                </span>
                <button
                  type="button"
                  className="pf-btn pf-btn--ghost pf-btn--sm pf-followed-tags__unfollow"
                  aria-label={followTagLabel(UNFOLLOW_TAG_TEXT, t.tag)}
                  aria-busy={store.isPending(t.tag) || undefined}
                  onClick={() => void unfollow(t)}
                >
                  {UNFOLLOW_TAG_TEXT}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
