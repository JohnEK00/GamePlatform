import { Link } from "react-router-dom";
import type { PersonResult } from "../api/types";
import { useAuth } from "../context/auth";
import { profilePath } from "../profile";
import { personStatsText } from "../search";
import { Avatar, Skeleton } from "./common";
import { FollowButton, useFollows } from "./Follow";

/** Avatar size in a person row. */
const AVATAR = 48;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * F033 people result: avatar, name (an h3 link to the profile), `@username`, a 2-line bio excerpt, stats and a
 * compact Follow button (or `Your profile` on the viewer's own row).
 */
export function PersonRow({ person }: { person: PersonResult }) {
  const { user: me } = useAuth();
  const follows = useFollows();
  const { user } = person;
  const name = user.displayName || user.username;
  const path = profilePath(user.username);
  const nameId = `person-${user.id || user.username}-name`;
  const serverFollowers = num(person.followers);
  const followers = follows?.peek(user.username)?.followers ?? serverFollowers;
  const isMe = !!me && (me.id === user.id || me.username === user.username);
  const bio = typeof person.bioExcerpt === "string" ? person.bioExcerpt.trim() : "";

  return (
    <article className="pf-person-row" aria-labelledby={nameId}>
      <Link to={path} className="pf-person-row__avatar" tabIndex={-1} aria-hidden="true">
        <Avatar user={user} size={AVATAR} />
      </Link>
      <div className="pf-person-row__body">
        <h3 id={nameId} className="pf-person-row__name">
          <Link to={path}>{name}</Link>
        </h3>
        <p className="pf-muted pf-small">@{user.username}</p>
        {bio ? <p className="pf-person-row__bio">{bio}</p> : null}
        <p className="pf-muted pf-small">{personStatsText(num(person.games), followers)}</p>
      </div>
      <div className="pf-person-row__actions">
        {isMe ? (
          <Link className="pf-btn pf-btn--ghost pf-btn--sm" to="/me">
            Your profile
          </Link>
        ) : (
          <FollowButton username={user.username} userId={user.id} isFollowing={person.isFollowing === true} followers={serverFollowers} displayName={name} variant="compact" />
        )}
      </div>
    </article>
  );
}

/** Loading placeholder of {@link PersonRow}: avatar circle and two text lines. */
export function PersonRowSkeleton() {
  return (
    <div className="pf-person-row pf-person-row--skeleton" aria-hidden="true">
      <div className="pf-person-row__avatar">
        <Skeleton width={AVATAR} height={AVATAR} radius={AVATAR / 2} />
      </div>
      <div className="pf-person-row__body">
        <Skeleton width="55%" height={16} />
        <Skeleton width="35%" height={12} />
      </div>
    </div>
  );
}
