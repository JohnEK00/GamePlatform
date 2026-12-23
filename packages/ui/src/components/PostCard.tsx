import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Post, UserRef } from "../api/types";
import { mentionPath } from "../mentions";
import { useApi, useConfig } from "../context/config";
import { useAuth } from "../context/auth";
import { useNotifications } from "../context/notifications";
import { useToast } from "../context/toast";
import { hasPostSocial, latestEdit, linkifyPost, postPath, repliesLinkLabel, repliesLinkText } from "../posts";
import { errorMessage, formatDate, timeAgo } from "../util";
import { blockActionLabel, blockedItemKey } from "../blocks";
import { COPY_LINK_TEXT, LINK_COPIED_TOAST, reportItemLabel, reportItemText } from "../itemMenu";
import { appShareUrl } from "../share";
import { tagPath } from "../tags";
import { SAVE_POST_TEXT, savePostLabel, UNSAVE_POST_TEXT } from "../savedPosts";
import { BlockedItem, useBlockedCollapse, useBlockItemAction } from "./Block";
import { EditedLabel } from "./EditedLabel";
import { ItemMenu, type ItemMenuEntry } from "./ItemMenu";
import { MUTE_POST_TEXT, mutePostLabel, UNMUTE_POST_TEXT } from "./MutePostButton";
import { muteToastText, useMuteToggle } from "./muteSupport";
import { PostEditForm } from "./PostEditForm";
import { Avatar, ConfirmDialog, Skeleton } from "./common";
import { HeartButton, type HeartState } from "./HeartButton";
import { PostAttachmentCard } from "./PostAttachmentCard";
import { PostImages } from "./PostImages";
import { ReportDialog, useReportPrompt } from "./Report";
import { useCopyLink } from "./useCopyLink";
import { useSaveToggle } from "./useSaveToggle";

/**
 * F030 § 0.4: a post body as plain text, with safe URLs as external links (never HTML). F046 section 0.4: with `mentions`
 * (the item's server-resolved users), matching @names are in-app links to the profile. F054 section 0.11: #tags (the
 * body's first 5 distinct ones) are in-app links to the tag page (`.pf-hashtag`, styled like mentions).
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
        ) : s.type === "tag" ? (
          <Link key={i} to={tagPath(s.tag)} className="pf-hashtag">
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
  /** F055: called after the server confirmed a save or an unsave made on this card (and after its Undo). */
  onSavedChange?: (post: Post, saved: boolean) => void;
  /** F059: the feed shows the post because the viewer follows this tag: a `From #{tag}` line first (feed only). */
  fromTag?: string;
};

const PIN = String.fromCodePoint(0x1f4cc);

/**
 * F030 section 0.13: one post (head, body, attachment, actions). F031 section 0.11: with the server's F031 fields the actions row
 * shows the heart and (outside the thread) a replies link. F056: then Delete (when allowed) and the More actions menu
 * (Copy link, Edit, Save post (F055), Mute post, Pin to profile, Block, Report). F042 section 0.13: a post by a user the viewer blocked
 * is collapsed to a placeholder with `Show post`.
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
  onSavedChange,
  fromTag,
  rootRef,
}: PostCardProps & { rootRef?: (el: HTMLElement | null) => void }) {
  const api = useApi();
  const config = useConfig();
  const toast = useToast();
  const { user } = useAuth();
  const notificationsSupported = useNotifications().supported;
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
  // F056 section 0.8: the More actions button (focus target after the editor closes).
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const pendingFocus = useRef<"more" | "article" | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const setRoot = useCallback(
    (el: HTMLElement | null) => {
      articleRef.current = el;
      rootRef?.(el);
    },
    [rootRef],
  );
  const latest = latestEdit(postProp, saved);
  const post = latest === postProp ? postProp : keepMuted(postProp, latest);

  // F053 section 0.13 / F056 section 0.8: after Save, Cancel or Escape, focus goes to the More actions button once the
  // actions row is back (or to the article when the button isn't connected).
  useLayoutEffect(() => {
    const req = pendingFocus.current;
    if (!req || editing) return;
    pendingFocus.current = null;
    const more = moreRef.current;
    const target = req === "more" && more && more.isConnected ? more : articleRef.current;
    target?.focus();
  });

  const closeEditor = () => {
    pendingFocus.current = "more";
    setEditing(false);
  };

  const onEditSaved = (next: Post) => {
    setSaved(next);
    closeEditor();
    onUpdated?.(next);
  };

  const author = post.author;
  const name = author.displayName || author.username;
  const authorPath = `/u/${encodeURIComponent(author.username)}`;
  const isAuthor = !!user && (user.id === author.id || user.username.toLowerCase() === author.username.toLowerCase());
  const canDelete = post.canDelete === true;
  // F056 section 0.1 item 4: one rule, "not yours" (signed out included: the log-in toast).
  const showReport = !isAuthor;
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
  // F040 section 0.7: the permalink only, signed in, only when the server sent the field, and with notifications.
  // F056 section 0.3: the toggle state lives here (the menu unmounts when it closes).
  const muteSupported = typeof post.notificationsMuted === "boolean";
  const { muted: muteState, toggle: toggleMute } = useMuteToggle("post", post.id, muteSupported ? post.notificationsMuted : undefined, {
    muted: muteToastText.postMuted,
    unmuted: muteToastText.postUnmuted,
  });
  const showMute = inThread && !!user && muteSupported && notificationsSupported;
  const muted = muteState === true;
  // F053 section 0.2: only when the server says so (older servers omit it); the client runs no timers.
  const showEdit = post.canEdit === true;
  // F055 section 0.7: signed in, and only when the server sent `saved` (older servers omit it).
  const { saved: saveState, toggle: toggleSave } = useSaveToggle(post, { onChange: onSavedChange });
  const showSave = !!user && typeof saveState === "boolean";
  const block =useBlockItemAction(author, "post", post.id);
  const reportPrompt = useReportPrompt();
  const copyLink = useCopyLink(appShareUrl(config, postPath(post.id)));
  const onCopyLink = () => {
    void copyLink.copy().then((ok) => {
      if (ok) toast.success(LINK_COPIED_TOAST);
    });
  };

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

  // F056 section 0.3: the menu groups (Share, You, Safety).
  const share: ItemMenuEntry[] = [{ key: "copy", text: COPY_LINK_TEXT, onSelect: onCopyLink }];
  const you: ItemMenuEntry[] = [];
  if (showEdit) you.push({ key: "edit", text: "Edit", ariaLabel: "Edit your post", className: "pf-post__edit", onSelect: () => setEditing(true) });
  if (showSave)
    you.push({
      key: "save",
      text: saveState ? UNSAVE_POST_TEXT : SAVE_POST_TEXT,
      ariaLabel: savePostLabel(saveState === true, name),
      className: "pf-post__save",
      onSelect: () => void toggleSave(!saveState),
    });
  if (showMute)
    you.push({
      key: "mute",
      text: muted ? UNMUTE_POST_TEXT : MUTE_POST_TEXT,
      ariaLabel: mutePostLabel(muted, name),
      className: "pf-post__mute",
      onSelect: () => void toggleMute(!muted),
    });
  if (showPin)
    you.push({
      key: "pin",
      text: pinned ? "Unpin" : "Pin to profile",
      className: "pf-post__pin",
      haspopup: !pinned && pinControl.replaces ? "dialog" : undefined,
      ariaDisabled: pinBusy,
      onSelect: onPinClick,
    });
  const safety: ItemMenuEntry[] = [];
  if (block)
    safety.push({
      key: "block",
      text: blockActionLabel(author.username),
      ariaLabel: blockActionLabel(author.username),
      className: "pf-post__block",
      haspopup: "dialog",
      onSelect: block,
    });
  if (showReport)
    safety.push({
      key: "report",
      text: reportItemText("post"),
      ariaLabel: reportItemLabel("post", name),
      className: "pf-post__report",
      haspopup: "dialog",
      onSelect: () => reportPrompt(() => setReportOpen(true)),
    });

  return (
    <article ref={setRoot} className={`pf-post${pinned ? " pf-post--pinned" : ""}`} tabIndex={-1} aria-labelledby={whoId} data-post-id={post.id} {...feedAttrs}>
      {pinned && (
        <p className="pf-post__pinned pf-muted pf-small">
          <span aria-hidden="true">{PIN}</span> Pinned
        </p>
      )}
      {fromTag && (
        <p className="pf-post__context pf-muted pf-small">
          From{" "}
          <Link to={tagPath(fromTag)} className="pf-post__context-tag">
            {`#${fromTag}`}
          </Link>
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
        <PostEditForm kind="post" id={editFormId} item={post} onSaved={onEditSaved} onCancel={closeEditor} />
      ) : (
        <>
          {post.body ? <PostBody body={post.body} mentions={post.mentions} /> : null}
          <PostImages post={post} />
        </>
      )}
      {post.attachment && !hideAttachment && !editing ? <PostAttachmentCard attachment={post.attachment} /> : null}
      {!editing && (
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
          {canDelete && (
            <button
              type="button"
              className="pf-linkbtn pf-linkbtn--danger pf-post__delete"
              aria-haspopup="dialog"
              aria-label={`Delete post by ${name}`}
              onClick={() => setConfirm(true)}
            >
              Delete
            </button>
          )}
          <ItemMenu kind="post" authorName={name} groups={[share, you, safety]} buttonRef={moreRef} />
        </div>
      )}
      {copyLink.fallback ? <div className="pf-itemmenu__fallback">{copyLink.fallback}</div> : null}
      <ReportDialog open={reportOpen} targetType="post" targetId={post.id} targetAuthor={name} onClose={() => setReportOpen(false)} />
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
