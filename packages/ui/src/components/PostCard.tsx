import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Post, UserRef } from "../api/types";
import { mentionPath } from "../mentions";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { useToast } from "../context/toast";
import { hasPostSocial, latestEdit, linkifyPost, postPath, repliesLinkLabel, repliesLinkText } from "../posts";
import { errorMessage, formatDate, timeAgo } from "../util";
import { blockedItemKey } from "../blocks";
import { BlockedItem, BlockItemButton, useBlockedCollapse } from "./Block";
import { EditedLabel } from "./EditedLabel";
import { MutePostButton } from "./MutePostButton";
import { PostEditForm } from "./PostEditForm";
import { Avatar, ConfirmDialog, Skeleton } from "./common";
import { HeartButton, type HeartState } from "./HeartButton";
import { PostAttachmentCard } from "./PostAttachmentCard";
import { PostImages } from "./PostImages";
import { ReportButton } from "./Report";

/**
 * F030 § 0.4: a post body as plain text, with safe URLs as external links (never HTML). F046 section 0.4: with `mentions`
 * (the item's server-resolved users), matching @names are in-app links to the profile.
 */
export function PostBody({ body, mentions }: { body: string; mentions?: readonly UserRef[] | null }) {
  const segments = useMemo(() => linkifyPost(body, mentions), [body, mentions]);
  return (
    <p className="pf-post__body">
      {segments.map((s, i) =>
        s.type === "link" ? (
          <a key={i} href={s.href} target="_blank" rel="noopener noreferrer nofollow ugc">
            {s.text}
            <span className="pf-sr-only"> (opens in a new tab)</span>
          </a>
        ) : s.type === "mention" ? (
          <Link key={i} to={mentionPath(s.username)} className="pf-mention">
            {s.text}
          </Link>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </p>
  );
}

export type PostCardProps = {
  post: Post;
  /** Called after a successful delete (the toast has shown). The caller removes the card and moves focus. */
  onDeleted?: (post: Post) => void;
  /**
   * F053: called with the saved post after an edit (the server's response, without `notificationsMuted`). The card
   * keeps its own saved copy too, so lists don't have to handle it.
   */
  onUpdated?: (post: Post) => void;
  /** Feed item id: adds `data-kind="postCreated" data-feed-id` (the feed's focus rule finds items by it). */
  feedId?: string;
  /**
   * F031: the card sits above its own reply thread (the permalink page), so the replies link is hidden. Default false.
   */
  inThread?: boolean;
  /** F043/F044: don't render the attachment card (lists on the attached game's or collection's own page). */
  hideAttachment?: boolean;
  /** F043/F044: a badge after the author's name, e.g. "Creator" on the game page. */
  authorBadge?: string;
  /** F045: the card is the profile's pinned post (the "Pinned" label and class). */
  pinned?: boolean;
  /** F045: author-only Pin/Unpin. `replaces`: another post is pinned now (pinning asks first). */
  pinControl?: { replaces: boolean; onChange: (post: Post, pinned: boolean) => void };
};

const PIN = String.fromCodePoint(0x1f4cc);
/** The Report button's flag glyph (decorative, aria-hidden). */
const FLAG = String.fromCodePoint(0x2691);

/**
 * F030 § 0.13: one post (head, body, attachment, Delete or Report). F031 § 0.11: with the server's F031 fields the
 * actions row always shows the heart and (outside the thread) a replies link before Delete / Report. F042 section
 * 0.13: a post by a user the viewer blocked is collapsed to a placeholder with `Show post`.
 */
export function PostCard(props: PostCardProps) {
  const { collapsed, show, focusRef } = useBlockedCollapse(props.post.author.id);
  if (collapsed)
    return <BlockedItem kind="post" username={props.post.author.username} onShow={show} itemKey={blockedItemKey("post", props.post.id)} />;
  return <PostCardView {...props} rootRef={focusRef} />;
}

/**
 * F040 section 0.4: `notificationsMuted` comes only from `GET /api/posts/{id}`. A post from another response (lock,
 * pin, edit) keeps the previous value.
 */
function keepMuted(prev: Post, next: Post): Post {
  if (typeof next.notificationsMuted === "boolean" || typeof prev.notificationsMuted !== "boolean") return next;
  return { ...next, notificationsMuted: prev.notificationsMuted };
}

function PostCardView({
  post: postProp,
  onDeleted,
  onUpdated,
  feedId,
  inThread = false,
  hideAttachment = false,
  authorBadge,
  pinned = false,
  pinControl,
  rootRef,
}: PostCardProps & { rootRef?: (el: HTMLElement | null) => void }) {
  const api = useApi();
  const toast = useToast();
  const { user } = useAuth();
  const whoId = useId();
  const editFormId = useId();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pinConfirm, setPinConfirm] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const pinBusyRef = useRef(false);
  // F053 section 0.14: the latest saved copy (so every list works without changes) and the editor.
  const [saved, setSaved] = useState<Post | null>(null);
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const pendingFocus = useRef<"edit" | "article" | null>(null);
  const setRoot = useCallback(
    (el: HTMLElement | null) => {
      articleRef.current = el;
      rootRef?.(el);
    },
    [rootRef],
  );
  const latest = latestEdit(postProp, saved);
  const post = latest === postProp ? postProp : keepMuted(postProp, latest);

  // F053 section 0.13: after Save, Cancel or Escape, focus goes back to Edit once the actions row is back (or to the
  // article when the post can no longer be edited).
  useLayoutEffect(() => {
    const req = pendingFocus.current;
    if (!req || editing) return;
    pendingFocus.current = null;
    const target = req === "edit" && editRef.current ? editRef.current : articleRef.current;
    target?.focus();
  });

  const closeEditor = (next: Post | null) => {
    const current = next ?? post;
    pendingFocus.current = current.canEdit === true ? "edit" : "article";
    setEditing(false);
  };

  const onEditSaved = (next: Post) => {
    setSaved(next);
    closeEditor(next);
    onUpdated?.(next);
  };

  const author = post.author;
  const name = author.displayName || author.username;
  const authorPath = `/u/${encodeURIComponent(author.username)}`;
  const isAuthor = !!user && (user.id === author.id || user.username.toLowerCase() === author.username.toLowerCase());
  const canDelete = post.canDelete === true;
  const showReport = !canDelete && !isAuthor;
  const social = hasPostSocial(post);
  const hearts = social ? Math.max(0, post.hearts ?? 0) : 0;
  const replyCount = social ? Math.max(0, post.replyCount ?? 0) : 0;
  const showReplies = social && !inThread && !(post.locked === true && replyCount === 0);
  const onToggle = (on: boolean): Promise<HeartState> =>
    api.setPostHeart(post.id, on).then((r) => ({ hearts: r.hearts, myHeart: r.hearted, creatorHeart: false }));

  const doDelete = async () => {
    setBusy(true);
    try {
      await api.deletePost(post.id);
      setBusy(false);
      setConfirm(false);
      toast.success("Post deleted");
      onDeleted?.(post);
    } catch (err) {
      setBusy(false);
      setConfirm(false);
      toast.error("Couldn't delete the post", errorMessage(err));
    }
  };

  const showPin = !!pinControl && isAuthor;
  // F040 section 0.7: the permalink only, signed in, and only when the server sent the field.
  const showMute = inThread && !!user && typeof post.notificationsMuted === "boolean";
  // F053 section 0.2: only when the server says so (older servers omit it); the client runs no timers.
  const showEdit = post.canEdit === true;

  /** F045 section 0.8: pin (`on`) or unpin; the dialog (if open) closes either way. */
  const doPin = async (on: boolean) => {
    if (pinBusyRef.current || !pinControl) return;
    pinBusyRef.current = true;
    setPinBusy(true);
    try {
      const updated = on ? await api.pinPost(post.id) : await api.unpinPost(post.id);
      pinBusyRef.current = false;
      setPinBusy(false);
      setPinConfirm(false);
      toast.success(on ? "Post pinned to your profile" : "Post unpinned");
      pinControl.onChange(updated && typeof updated === "object" && updated.id === post.id ? updated : { ...post, pinned: on }, on);
    } catch (err) {
      pinBusyRef.current = false;
      setPinBusy(false);
      setPinConfirm(false);
      toast.error(on ? "Couldn't pin the post" : "Couldn't unpin the post", errorMessage(err));
    }
  };

  const onPinClick = () => {
    if (pinBusyRef.current || !pinControl) return;
    if (pinned) void doPin(false);
    else if (pinControl.replaces) setPinConfirm(true);
    else void doPin(true);
  };

  const feedAttrs = feedId !== undefined ? { "data-kind": "postCreated", "data-feed-id": feedId } : {};

  return (
    <article ref={setRoot} className={`pf-post${pinned ? " pf-post--pinned" : ""}`} tabIndex={-1} aria-labelledby={whoId} data-post-id={post.id} {...feedAttrs}>
      {pinned && (
        <p className="pf-post__pinned pf-muted pf-small">
          <span aria-hidden="true">{PIN}</span> Pinned
        </p>
      )}
      <div className="pf-post__head">
        <Link to={authorPath} className="pf-post__avatar" tabIndex={-1} aria-hidden="true">
          <Avatar user={author} size={40} />
        </Link>
        <div id={whoId} className="pf-post__who">
          <Link to={authorPath} className="pf-post__author">
            <strong>{name}</strong>
          </Link>
          {authorBadge ? <span className="pf-badge pf-badge--creator">{authorBadge}</span> : null}
          <span className="pf-muted">@{author.username}</span>
          <span aria-hidden="true"> · </span>
          <Link to={postPath(post.id)} className="pf-post__time pf-muted">
            <time dateTime={post.createdAt} title={formatDate(post.createdAt)}>
              {timeAgo(post.createdAt)}
            </time>
          </Link>
          <EditedLabel editedAt={post.editedAt} className="pf-post__edited" />
        </div>
      </div>
      {/* F038 section 0.8: head, body (omitted when empty), images, attachment, actions. F053: the editor replaces the
          body and images, and the actions row is hidden while it is open. */}
      {editing ? (
        <PostEditForm kind="post" id={editFormId} item={post} onSaved={onEditSaved} onCancel={() => closeEditor(null)} />
      ) : (
        <>
          {post.body ? <PostBody body={post.body} mentions={post.mentions} /> : null}
          <PostImages post={post} />
        </>
      )}
      {post.attachment && !hideAttachment ? <PostAttachmentCard attachment={post.attachment} /> : null}
      {!editing && (social || canDelete || showReport || showPin || showMute || showEdit) && (
        <div className={`pf-post__actions${social ? " pf-post__actions--social" : ""}`}>
          {social && (
            <HeartButton
              comment={{ id: post.id, author, hearts, myHeart: post.myHeart === true, creatorHeart: false }}
              interactive={!!user && !isAuthor}
              subject="post"
              onToggle={onToggle}
            />
          )}
          {showReplies && (
            <Link className="pf-linkbtn pf-post__replies" to={postPath(post.id)} aria-label={repliesLinkLabel(replyCount, name)}>
              <span aria-hidden="true">💬</span> {repliesLinkText(replyCount)}
            </Link>
          )}
          {showMute && <MutePostButton postId={post.id} muted={post.notificationsMuted} authorName={name} />}
          {/* F053 section 0.13: after Mute post, before Pin. */}
          {showEdit && (
            <button
              ref={editRef}
              type="button"
              className="pf-btn pf-btn--ghost pf-btn--sm pf-post__edit"
              aria-label="Edit your post"
              aria-expanded={editing}
              aria-controls={editing ? editFormId : undefined}
              onClick={() => setEditing(true)}
            >
              Edit
            </button>
          )}
          {showPin && (
            <button
              type="button"
              className="pf-btn pf-btn--ghost pf-btn--sm pf-post__pin"
              aria-haspopup={!pinned && pinControl.replaces ? "dialog" : undefined}
              aria-disabled={pinBusy || undefined}
              onClick={onPinClick}
            >
              {pinned ? "Unpin" : "Pin to profile"}
            </button>
          )}
          {/* F042b (F040 spec section 0.10): right before Delete or Report. */}
          <BlockItemButton user={author} kind="post" id={post.id} variant="button" className="pf-post__block" />
          {canDelete ? (
            <button
              type="button"
              className="pf-btn pf-btn--ghost pf-btn--sm pf-btn--danger-text"
              aria-haspopup="dialog"
              aria-label={`Delete post by ${name}`}
              onClick={() => setConfirm(true)}
            >
              Delete
            </button>
          ) : showReport ? (
            <ReportButton targetType="post" targetId={post.id} targetAuthor={name} className="pf-btn pf-btn--ghost pf-btn--sm" ariaLabel={`Report post by ${name}`}>
              <span aria-hidden="true">{FLAG}</span> Report
            </ReportButton>
          ) : null}
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        title="Delete this post?"
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={() => void doDelete()}
        onCancel={() => !busy && setConfirm(false)}
      >
        It's removed from the profile and from followers' feeds. This can't be undone.
      </ConfirmDialog>
      {showPin && (
        <ConfirmDialog
          open={pinConfirm}
          title="Replace your pinned post?"
          confirmLabel="Pin this post"
          busy={pinBusy}
          onConfirm={() => void doPin(true)}
          onCancel={() => !pinBusyRef.current && setPinConfirm(false)}
        >
          Your profile shows one pinned post. This post will take its place, and the other one goes back to its spot in your posts.
        </ConfirmDialog>
      )}
    </article>
  );
}

/** F030: placeholder card while posts load. */
export function PostCardSkeleton() {
  return (
    <div className="pf-post pf-post--skeleton" aria-hidden="true">
      <div className="pf-post__head">
        <Skeleton width={40} height={40} radius={20} />
        <Skeleton width={160} height={14} />
      </div>
      <div className="pf-post__skeleton-lines">
        <Skeleton width="90%" height={16} />
        <Skeleton width="60%" height={16} />
      </div>
    </div>
  );
}
