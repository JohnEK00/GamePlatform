import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { commentPermalink } from "../api/comments";
import type { Comment, UserRef } from "../api/types";
import { linkifyMentions, mentionPath } from "../mentions";
import { formatDate, timeAgo } from "../util";
import { blockActionLabel, blockedItemKey } from "../blocks";
import { COPY_LINK_TEXT, LINK_COPIED_TOAST, reportItemLabel, reportItemText } from "../itemMenu";
import { appShareUrl } from "../share";
import { BlockedItem, useBlockedCollapse, useBlockItemAction } from "./Block";
import { Avatar } from "./common";
import { HeartButton, type HeartState } from "./HeartButton";
import { ItemMenu, type ItemMenuEntry } from "./ItemMenu";
import { muteToastText, useMuteToggle } from "./muteSupport";
import { ReportDialog, useReportPrompt } from "./Report";
import { useCopyLink } from "./useCopyLink";
import { useConfig } from "../context/config";
import { useNotifications } from "../context/notifications";
import { useToast } from "../context/toast";

export type CommentItemProps = {
  comment: Comment;
  /** The game page the permalink points at (defaults to `comment.gameId`). */
  gameId?: string;
  /** The viewer's user id (null when anonymous). */
  viewerId: string | null;
  /** Replies get a smaller avatar and the "Replying to" line. */
  isReply?: boolean;
  /** `pf-comment--highlight` (permalink target). */
  highlighted?: boolean;
  /** Hide Reply and hearts (pre-F006 servers). */
  legacy?: boolean;
  /** The thread this comment belongs to (its own id when top-level); Reply buttons control `reply-form-{threadId}`. */
  threadId: string;
  /** True while the thread's reply form is open from this comment's Reply button. */
  replyExpanded?: boolean;
  onReply?: (comment: Comment) => void;
  onDelete?: (comment: Comment) => void;
  deleting?: boolean;
  onHeartChange?: (comment: Comment, next: HeartState) => void;
  /** F017: Pin / Unpin (top-level comments with `canModerate` only). */
  onPin?: (comment: Comment) => void;
  /** F017: Lock / Unlock (top-level comments with `canModerate` only). */
  onLock?: (comment: Comment) => void;
  /** F017: a pin request is in flight (the button ignores clicks but keeps focus). */
  pinBusy?: boolean;
  /** F017: a lock request is in flight. */
  lockBusy?: boolean;
  /** F017: the thread is locked and the viewer can't moderate it: no Reply button. */
  repliesLocked?: boolean;
};

export function displayName(u: { displayName?: string; username: string }): string {
  return u.displayName || u.username;
}

/**
 * F046 section 0.4: a comment body as plain text with server-resolved @mentions as in-app profile links. Comments never link
 * URLs. Without mentions (older servers) it is the plain body.
 */
export function CommentBody({ body, mentions }: { body: string; mentions?: readonly UserRef[] | null }) {
  const segments = useMemo(() => linkifyMentions(body, mentions ?? []), [body, mentions]);
  if (!segments.some((s) => s.type === "mention")) return <p className="pf-comment__body">{body}</p>;
  return (
    <p className="pf-comment__body">
      {segments.map((s, i) =>
        s.type === "mention" ? (
          <Link key={i} to={mentionPath(s.username)} className="pf-mention">
            {s.text}
          </Link>
        ) : (
          <Fragment key={i}>{s.text}</Fragment>
        ),
      )}
    </p>
  );
}

/**
 * One comment or reply (F006 spec sections 2.1 and 2.6): an <article> labelled by its author, with its action row. F042
 * section 0.13: a comment by a user the viewer blocked is collapsed to a placeholder with `Show comment` (a top-level
 * comment's replies are rendered by the thread, so other people's replies stay visible).
 */
export function CommentItem(props: CommentItemProps) {
  const { collapsed, show, focusRef } = useBlockedCollapse(props.comment.author.id);
  if (collapsed)
    return (
      <BlockedItem
        kind="comment"
        username={props.comment.author.username}
        onShow={show}
        id={`comment-${props.comment.id}`}
        itemKey={blockedItemKey("comment", props.comment.id)}
      />
    );
  return <CommentItemView {...props} rootRef={focusRef} />;
}

function CommentItemView({
  rootRef,
  comment: c,
  gameId,
  viewerId,
  isReply = false,
  highlighted = false,
  legacy = false,
  threadId,
  replyExpanded = false,
  onReply,
  onDelete,
  deleting = false,
  onHeartChange,
  onPin,
  onLock,
  pinBusy = false,
  lockBusy = false,
  repliesLocked = false,
}: CommentItemProps & { rootRef?: (el: HTMLElement | null) => void }) {
  const name = displayName(c.author);
  const profile = `/u/${encodeURIComponent(c.author.username)}`;
  const authorId = `comment-${c.id}-author`;
  const isAuthor = !!viewerId && viewerId === c.author.id;
  const tools = !isReply && !legacy && c.canModerate;
  // F018 § 2.2: top-level only, signed in, server sends `threadMuted`, notifications supported.
  const notificationsSupported = useNotifications().supported;
  const canMute = !!viewerId && !isReply && !legacy && typeof c.threadMuted === "boolean" && notificationsSupported;
  // F056 section 0.3: the toggle, the Report dialog and the Copy link fallback live here (the menu unmounts on close).
  const { muted: muteState, toggle: toggleMute } = useMuteToggle("thread", c.id, c.threadMuted === true, {
    muted: muteToastText.threadMuted,
    unmuted: muteToastText.threadUnmuted,
  });
  const muted = muteState === true;
  const config = useConfig();
  const toast = useToast();
  const [reportOpen, setReportOpen] = useState(false);
  const reportPrompt = useReportPrompt();
  const block = useBlockItemAction(c.author, "comment", c.id);
  const copyLink = useCopyLink(appShareUrl(config, commentPermalink(gameId ?? c.gameId, c.id)));

  const share: ItemMenuEntry[] = [
    {
      key: "copy",
      text: COPY_LINK_TEXT,
      onSelect: () => {
        void copyLink.copy().then((ok) => {
          if (ok) toast.success(LINK_COPIED_TOAST);
        });
      },
    },
  ];
  const you: ItemMenuEntry[] = canMute
    ? [
        {
          key: "mute",
          text: muted ? "Unmute thread" : "Mute thread",
          ariaLabel: `${muted ? "Unmute thread" : "Mute thread"} by ${name}`,
          className: "pf-comment__mute",
          id: `mute-btn-${c.id}`,
          onSelect: () => void toggleMute(!muted),
        },
      ]
    : [];
  const moderate: ItemMenuEntry[] = [];
  if (tools && onPin)
    moderate.push({
      key: "pin",
      text: c.pinned ? "Unpin" : "Pin",
      ariaLabel: `${c.pinned ? "Unpin" : "Pin"} comment by ${name}`,
      className: "pf-comment__tool",
      id: `pin-btn-${c.id}`,
      busy: pinBusy,
      onSelect: () => {
        if (!pinBusy) onPin(c);
      },
    });
  if (tools && onLock)
    moderate.push({
      key: "lock",
      text: c.locked ? "Unlock replies" : "Lock replies",
      ariaLabel: `${c.locked ? "Unlock" : "Lock"} replies to comment by ${name}`,
      className: "pf-comment__tool",
      id: `lock-btn-${c.id}`,
      busy: lockBusy,
      onSelect: () => {
        if (!lockBusy) onLock(c);
      },
    });
  const safety: ItemMenuEntry[] = [];
  if (block)
    safety.push({
      key: "block",
      text: blockActionLabel(c.author.username),
      ariaLabel: blockActionLabel(c.author.username),
      className: "pf-comment__block",
      haspopup: "dialog",
      onSelect: block,
    });
  // Section 0.1 item 4: "not yours", signed out included (the log-in toast).
  if (!isAuthor)
    safety.push({
      key: "report",
      text: reportItemText("comment"),
      ariaLabel: reportItemLabel("comment", name),
      className: "pf-comment__report",
      haspopup: "dialog",
      onSelect: () => reportPrompt(() => setReportOpen(true)),
    });

  const className =`pf-comment${isReply ? " pf-comment--reply" : ""}${highlighted ? " pf-comment--highlight" : ""}`;
  return (
    <article ref={rootRef} id={`comment-${c.id}`} className={className} aria-labelledby={authorId} tabIndex={-1}>
      <Link to={profile} className="pf-comment__avatar" tabIndex={-1} aria-hidden="true">
        <Avatar user={c.author} size={isReply ? 28 : 32} />
      </Link>
      <div className="pf-comment__main">
        <div className="pf-comment__head">
          <Link to={profile} className="pf-comment__author" id={authorId}>
            {name}
          </Link>
          {c.isCreator && <span className="pf-badge pf-badge--creator">Creator</span>}
          {!isReply && c.pinned && (
            <span className="pf-badge pf-badge--pinned">
              <span aria-hidden="true">📌</span> Pinned
            </span>
          )}
          {!isReply && c.locked && (
            <span className="pf-badge pf-badge--locked">
              <span aria-hidden="true">🔒</span> Locked
            </span>
          )}
          <Link to={commentPermalink(gameId ?? c.gameId, c.id)} className="pf-comment__time pf-muted pf-small" title={`${formatDate(c.createdAt)} · link to this comment`}>
            <time dateTime={c.createdAt}>{timeAgo(c.createdAt)}</time>
          </Link>
          {isReply && c.replyTo && (
            <span className="pf-comment__replyto pf-muted pf-small">
              Replying to <Link to={`/u/${encodeURIComponent(c.replyTo.username)}`}>@{c.replyTo.username}</Link>
            </span>
          )}
        </div>
        <CommentBody body={c.body} mentions={c.mentions} />
        <div className="pf-comment__actions">
          {/* F056 section 0.2 (M6): the heart first, then Reply. */}
          {!legacy && (
            <HeartButton comment={c} interactive={!!viewerId && !isAuthor} onChange={onHeartChange ? (next) => onHeartChange(c, next) : undefined} />
          )}
          {viewerId && !legacy && onReply && !repliesLocked && (
            <button
              type="button"
              id={`reply-btn-${c.id}`}
              className="pf-linkbtn pf-comment__reply"
              aria-expanded={replyExpanded}
              aria-controls={`reply-form-${threadId}`}
              aria-label={`Reply to ${name}`}
              onClick={() => onReply(c)}
            >
              Reply
            </button>
          )}
          {c.canDelete && onDelete && (
            <button
              type="button"
              id={`delete-btn-${c.id}`}
              className="pf-linkbtn pf-linkbtn--danger"
              aria-label={`${deleting ? "Deleting" : "Delete"} comment by ${name}`}
              aria-busy={deleting || undefined}
              onClick={() => onDelete(c)}
              disabled={deleting}
              aria-haspopup={!isReply && "replyCount" in c && (c as { replyCount: number }).replyCount > 0 ? "dialog" : undefined}
            >
              {deleting ? "Deleting…" : "Delete"}
            </button>
          )}
          <ItemMenu kind="comment" authorName={name} groups={[share, you, moderate, safety]} buttonId={`more-btn-${c.id}`} />
        </div>
        {copyLink.fallback ? <div className="pf-itemmenu__fallback">{copyLink.fallback}</div> : null}
      </div>
      <ReportDialog open={reportOpen} targetType="comment" targetId={c.id} targetAuthor={name} onClose={() => setReportOpen(false)} />
    </article>
  );
}
