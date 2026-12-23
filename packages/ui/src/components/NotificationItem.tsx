import { Fragment, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import type { Notification } from "../api/types";
import { useApi } from "../context/config";
import { isKnownNotification, MUTE_THIS_POST_LABEL, muteActionFor, notificationParts, safeNotificationPath, screenshotThumb, type MuteAction } from "../notifications";
import { timeAgo } from "../util";
import { Avatar } from "./common";

/**
 * F024 § 0.9: the decorative 48 px preview of a screenshotPosted item (inside the item's link; the summary names it).
 * The API hook lives here so other kinds never need the API context.
 */
export function NotificationShot({ thumbUrl }: { thumbUrl: string }) {
  const api = useApi();
  return <img className="pf-notif__shot" src={api.url(thumbUrl)} alt="" loading="lazy" width={48} height={48} />;
}

/** F061 section 0.5: the star of `homePicked` rows (U+2605), built here so this file adds no non-ASCII literal. */
const STAR = String.fromCodePoint(0x2605);

/**
 * F061 section 0.5: the avatar slot of an actorless `homePicked` row: the game's 36 px thumbnail, or a star placeholder
 * without one. Decorative (the avatars span is aria-hidden; the summary names the game).
 */
export function NotificationGameThumb({ thumbnailUrl }: { thumbnailUrl: string | null | undefined }) {
  const api = useApi();
  if (typeof thumbnailUrl !== "string" || thumbnailUrl === "") {
    return <span className="pf-notif__game-thumb pf-notif__game-thumb--empty">{STAR}</span>;
  }
  return <img className="pf-notif__game-thumb" src={api.url(thumbnailUrl)} alt="" loading="lazy" width={36} height={36} />;
}

export type NotificationItemProps = {
  item: Notification;
  /** Called on activation (before the link navigates). Mark the item read and close containers here. */
  onActivate?: (item: Notification, e: MouseEvent<HTMLAnchorElement>) => void;
  /** "panel": one-line excerpt; "page": up to 2 lines. */
  variant?: "panel" | "page";
  /**
   * F018 section 2.3: show the "Mute game" / "Mute thread" (F040: "Mute this post") button after the link (the full page
   * only). Items without a mute target (follows, missing fields) get none.
   */
  showMute?: boolean;
  /** F018: the mute button was activated. */
  onMute?: (item: Notification, action: MuteAction) => void;
  /** F018: a mute request for this item is in flight (the button ignores clicks but keeps focus). */
  muteBusy?: boolean;
};

/** One notification row: a single link (one Tab stop) with avatars, summary, excerpt and time (spec § 2.2). */
export function NotificationItem({ item, onActivate, variant = "panel", showMute = false, onMute, muteBusy = false }: NotificationItemProps) {
  if (!isKnownNotification(item)) return null;
  const parts = notificationParts(item);
  const unread = !item.read;
  // F061: a platform kind has no actors; its avatar slot shows the game instead.
  const homePick = item.kind === "homePicked";
  const actors = homePick ? [] : item.actors.slice(0, 2);
  const mute = showMute && onMute ? muteActionFor(item) : null;
  const shot = screenshotThumb(item);
  return (
    <li className={`pf-notif pf-notif--${variant}${unread ? " pf-notif--unread" : ""}${mute ? " pf-notif--mutable" : ""}`} data-notif-id={item.id}>
      <Link to={safeNotificationPath(item.path)} className="pf-notif__link" onClick={(e) => onActivate?.(item, e)}>
        <span className={`pf-notif__avatars${actors.length > 1 ? " pf-notif__avatars--stack" : ""}`} aria-hidden="true">
          {actors.map((a) => (
            <Avatar key={a.id} user={a} size={actors.length > 1 ? 28 : 36} />
          ))}
          {homePick && <NotificationGameThumb thumbnailUrl={item.game?.thumbnailUrl} />}
        </span>
        <span className="pf-notif__body">
          <span className="pf-notif__text" id={mute ? `pf-notif-text-${item.id}` : undefined}>
            {unread && <span className="pf-sr-only">Unread: </span>}
            {parts.map((p, i) =>
              p.type === "name" ? (
                <strong key={i}>{p.text}</strong>
              ) : p.type === "title" ? (
                <span key={i} className="pf-notif__game">
                  {p.text}
                </span>
              ) : (
                <Fragment key={i}>{p.text}</Fragment>
              ),
            )}
          </span>
          {item.excerpt && <span className="pf-notif__excerpt">“{item.excerpt}”</span>}
          <span className="pf-notif__meta">
            {item.kind === "heart" && item.creatorHeart && (
              <span className="pf-heart-creator" role="img" aria-label="Hearted by the creator">
                <span aria-hidden="true">♥ Creator</span>
              </span>
            )}
            {item.kind === "pinned" && (
              <span className="pf-notif__kind pf-notif__kind--pinned" aria-hidden="true">
                📌
              </span>
            )}
            {item.kind === "addedToCollection" && (
              <span className="pf-notif__kind pf-notif__kind--collection" aria-hidden="true">
                📚
              </span>
            )}
            {item.kind === "screenshotPosted" && (
              <span className="pf-notif__kind pf-notif__kind--screenshot" aria-hidden="true">
                📷
              </span>
            )}
            {item.kind === "postReply" && (
              <span className="pf-notif__kind pf-notif__kind--post-reply" aria-hidden="true">
                💬
              </span>
            )}
            {(item.kind === "postHeart" || item.kind === "postReplyHeart") && (
              <span className="pf-notif__kind pf-notif__kind--post-heart" aria-hidden="true">
                ♥
              </span>
            )}
            {item.kind === "mention" && (
              <span className="pf-notif__kind pf-notif__kind--mention" aria-hidden="true">
                @
              </span>
            )}
            {homePick && (
              <span className="pf-notif__kind pf-notif__kind--home-pick" aria-hidden="true">
                {STAR}
              </span>
            )}
            <time dateTime={item.updatedAt}>{timeAgo(item.updatedAt)}</time>
          </span>
        </span>
        {shot && <NotificationShot thumbUrl={shot} />}
        {unread &&<span className="pf-notif__dot" aria-hidden="true" />}
      </Link>
      {mute && (
        <button
          type="button"
          className="pf-linkbtn pf-notif__mute"
          aria-label={mute.label}
          aria-describedby={`pf-notif-text-${item.id}`}
          aria-busy={muteBusy || undefined}
          onClick={() => {
            if (!muteBusy) onMute?.(item, mute);
          }}
        >
          {mute.target === "thread" ? "Mute thread" : mute.target === "post" ? MUTE_THIS_POST_LABEL : "Mute game"}
        </button>
      )}
    </li>
  );
}
