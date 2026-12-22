import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { Post } from "../api/types";
import { useApi, useConfig } from "../context/config";
import { PageError } from "../components/PageStates";
import { BlockedItem, BlockRevealProvider, useBlockedCollapse } from "../components/Block";
import { CopyLinkButton } from "../components/CopyLinkButton";
import { PostCard, PostCardSkeleton } from "../components/PostCard";
import { PostThread } from "../components/PostThread";
import { useRouteFocusOptOut } from "../components/RouteFocus";
import { profilePath } from "../profile";
import { postShareUrl } from "../share";
import { useAsync, useDocumentTitle } from "../util";
import type { PostsLocationState } from "./ProfileSections";
import { blockedItemKey } from "../blocks";

/**
 * F040 section 0.4: `notificationsMuted` comes only from `GET /api/posts/{id}`. A post from another response (the lock
 * toggle) keeps the permalink's value, so `Mute post` doesn't disappear or reset.
 */
function keepMuted(prev: Post, next: Post): Post {
  if (typeof next.notificationsMuted === "boolean" || typeof prev.notificationsMuted !== "boolean") return next;
  return { ...next, notificationsMuted: prev.notificationsMuted };
}

/**
 * F030 § 0.15: `/p/:id`, the permalink of one post (public). F031 § 0.16: the reply thread below it, with
 * `?reply={replyId}` deep links. The page keeps a local copy of the post that the thread updates (lock, replyCount).
 */
export function PostPage() {
  const { id = "" } = useParams();
  const [searchParams] = useSearchParams();
  const replyId = searchParams.get("reply") || null;
  const api = useApi();
  const config = useConfig();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useAsync<Post>(() => api.getPost(id), [api, id]);
  // Local post state, initialised from (and reset by) each fetch.
  const [local, setLocal] = useState<{ from: Post; post: Post } | null>(null);
  const fetched = data && data.id === id ? data : undefined;
  if (fetched && local?.from !== fetched) setLocal({ from: fetched, post: fetched });
  const post = fetched ? (local?.from === fetched ? local.post : fetched) : undefined;
  // F042 section 0.13: a post by a user the viewer blocked is one placeholder for the post and its thread.
  // Keyed by the post id: a `Show post` here doesn't carry over to another permalink.
  const { collapsed, show } = useBlockedCollapse(post?.author.id, id);
  // F048: PostThread focuses the reply itself (only once the post is shown).
  useRouteFocusOptOut(replyId !== null && !collapsed);
  // After `Show post`: focus the post's article.
  const focusPost = useRef(false);
  useEffect(() => {
    if (collapsed || !focusPost.current || !post) return;
    focusPost.current = false;
    const cards = document.querySelectorAll<HTMLElement>(".pf-post-page article.pf-post");
    Array.from(cards)
      .find((c) => c.getAttribute("data-post-id") === post.id)
      ?.focus();
  }, [collapsed, post]);
  const name = post ? post.author.displayName || post.author.username : "";
  useDocumentTitle(post ? `Post by ${name}` : undefined);

  if (error) return <PageError error={error} onRetry={reload} what="post" className="pf-post-page" />;
  if (!post || loading)
    return (
      <div className="pf-container pf-page pf-post-page" aria-busy="true">
        <PostCardSkeleton />
      </div>
    );

  const postsPath = profilePath(post.author.username, "posts");
  const onDeleted = () => {
    const state: PostsLocationState = { focusPostsHeading: true };
    navigate(postsPath, { replace: true, state });
  };
  // F053 section 0.14 (and the thread's lock / replyCount changes): responses other than `GET /api/posts/{id}` have no
  // `notificationsMuted`, so the permalink's value is kept.
  const updatePost = (next: Post) => setLocal((l) => (l && l.post.id === next.id ? { ...l, post: keepMuted(l.post, next) } : l));

  if (collapsed)
    return (
      <div className="pf-container pf-page pf-post-page">
        <h1 className="pf-sr-only">Post by {name}</h1>
        <BlockedItem
          kind="post"
          username={post.author.username}
          itemKey={blockedItemKey("post", post.id)}
          onShow={() => {
            // A `?reply=` target is focused by the thread instead.
            focusPost.current = replyId === null;
            show();
          }}
        />
      </div>
    );

  return (
    <div className="pf-container pf-page pf-post-page">
      <h1 className="pf-sr-only">Post by {name}</h1>
      {/* After `Show post` the author's post and their replies in the thread stay revealed here. */}
      <BlockRevealProvider userId={post.author.id}>
        <PostCard post={post} onDeleted={onDeleted} onUpdated={updatePost} inThread />
        <div className="pf-post-page__actions">
          <CopyLinkButton url={postShareUrl(config, post.id)} />
          <Link to={postsPath} className="pf-small">
            More posts by {name} {String.fromCharCode(0x2192)}
          </Link>
        </div>
        {typeof post.replyCount === "number" && (
          <PostThread post={post} replyId={replyId} onPostChange={updatePost} />
        )}
      </BlockRevealProvider>
    </div>
  );
}
