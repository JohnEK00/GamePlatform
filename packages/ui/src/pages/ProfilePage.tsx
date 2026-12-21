import { useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useMatch, useNavigate, useOutletContext, useParams } from "react-router-dom";
import type { UserProfileResponse } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { PageError } from "../components/PageStates";
import { BLOCKED_NOTICE_TITLE_ID, BlockedNotice, BlockRevealProvider, ProfileBlockScope, useProfileBlocked } from "../components/Block";
import { useCollectionsSupported } from "../components/collectionsSupport";
import { ProfileHeader, ProfileHeaderSkeleton } from "../components/ProfileHeader";
import { profilePath } from "../profile";
import { useToast } from "../context/toast";
import { errorMessage, formatCount, useAsync } from "../util";

/** What the profile shell passes to its sections (`useProfileOutlet()`). */
export type ProfileOutletContext = {
  profile: UserProfileResponse;
  /** The viewer is this user. */
  isMe: boolean;
  /** Refetches the profile (header and counts). */
  reload: () => void;
};

/** The profile shell's context, or null when rendered outside the shell (e.g. a standalone test route). */
export function useProfileOutlet(): ProfileOutletContext | null {
  const ctx = useOutletContext<ProfileOutletContext | undefined>();
  return ctx && typeof ctx === "object" && "profile" in ctx ? ctx : null;
}

/** `?page=n` on the bare profile URL (the pre-F028 games pager): n ≥ 2, else null. */
function legacyPage(search: string): number | null {
  const raw = new URLSearchParams(search).get("page");
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 2 ? n : null;
}

function Count({ n }: { n: number | undefined }) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return (
    <>
      {" "}
      <span className="pf-profile-tabs__count">{formatCount(n)}</span>
    </>
  );
}

const tabClass = ({ isActive }: { isActive: boolean }) => `pf-tab pf-profile-tabs__link${isActive ? " is-active" : ""}`;

/** F028 section strip: links (not ARIA tabs), one per section URL; React Router marks the current one. */
function ProfileTabs({ profile }: { profile: UserProfileResponse }) {
  const collections = useCollectionsSupported();
  const location = useLocation();
  const ref = useRef<HTMLElement>(null);
  const base = profilePath(profile.user.username);
  const stats = profile.stats;

  // Keep the active link visible when the strip scrolls horizontally (narrow screens).
  useEffect(() => {
    const nav = ref.current;
    if (!nav || nav.scrollWidth <= nav.clientWidth) return;
    const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (active && typeof active.scrollIntoView === "function") active.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [location.pathname]);

  return (
    <nav className="pf-profile-tabs" aria-label="Profile sections" ref={ref}>
      <NavLink to={base} end className={tabClass}>
        Overview
      </NavLink>
      {typeof stats?.posts === "number" && (
        <NavLink to={`${base}/posts`} className={tabClass}>
          Posts
          <Count n={stats.posts} />
        </NavLink>
      )}
      <NavLink to={`${base}/games`} className={tabClass}>
        Games
        <Count n={profile.gamesTotal} />
      </NavLink>
      <NavLink to={`${base}/screenshots`} className={tabClass}>
        Screenshots
        <Count n={stats?.screenshots} />
      </NavLink>
      {collections && (
        <NavLink to={`${base}/collections`} className={tabClass}>
          Collections
          <Count n={stats?.collections} />
        </NavLink>
      )}
    </nav>
  );
}

/**
 * F028 profile shell (`/u/:username` layout route): loads the profile once per (username, viewer), renders the header
 * and the section strip, and the active section through `<Outlet context={{ profile, isMe, reload }} />`. Switching
 * sections never refetches or remounts the header. Also redirects the legacy `?page=n` URL to the Games section
 * and replaces a non-canonical username case in the URL.
 */
export function ProfilePage() {
  const { username = "" } = useParams();
  const api = useApi();
  const { user: me } = useAuth();
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const atIndex = useMatch("/u/:username");
  // Lookups are case-insensitive, so the canonical-case redirect doesn't refetch.
  const key = username.toLowerCase();
  const { data, loading, error, reload } = useAsync(() => api.getUser(username), [api, key, me?.id]);
  const current = !!data && data.user.username.toLowerCase() === key;

  // Canonical username: same section and search, exact case from the server.
  useEffect(() => {
    if (!data || !current || username === data.user.username) return;
    const parts = location.pathname.split("/");
    // ["", "u", "{username}", ...section]
    const suffix = parts.length > 3 ? `/${parts.slice(3).join("/")}` : "";
    navigate({ pathname: `${profilePath(data.user.username)}${suffix}`, search: location.search, hash: location.hash }, { replace: true });
  }, [data, current, username, location.pathname, location.search, location.hash, navigate]);

  // Review 11 L4: a failed background refetch (after posting or deleting) keeps the loaded profile on screen and is
  // reported as a toast. Only a load without current data shows the error or not-found page.
  const backgroundError = !!error && current;
  useEffect(() => {
    if (backgroundError) toast.error("Couldn't refresh the profile", errorMessage(error));
  }, [backgroundError, error, toast]);

  const legacy = atIndex ? legacyPage(location.search) : null;
  if (legacy !== null) return <Navigate to={`${profilePath(username, "games")}?page=${legacy}`} replace />;

  if (error && !current) return <PageError error={error} onRetry={reload} what="player" />;

  // A refetch of the same user (reload, viewer change) keeps the current content; a different user shows the skeleton.
  if (!data || !current || (loading && !current))
    return (
      <div className="pf-container pf-page pf-profile-page" aria-busy="true">
        <ProfileHeaderSkeleton />
      </div>
    );

  const isMe = !!me && me.id === data.user.id;
  return <ProfileShell key={key} profile={data} isMe={isMe} reload={reload} />;
}

/**
 * The loaded profile: header, then (F042 section 0.12) the blocked notice, and the section strip and outlet. For a
 * blocked user the sections wait for `View profile` and then render inside `BlockRevealProvider`. Keyed by the
 * username, so the `View profile` choice lasts until another profile is shown.
 */
function ProfileShell({ profile, isMe, reload }: { profile: UserProfileResponse; isMe: boolean; reload: () => void }) {
  const blocked = useProfileBlocked(profile, isMe);
  const [revealed, setRevealed] = useState(false);
  // A new block on this profile hides the sections again.
  const [prevBlocked, setPrevBlocked] = useState(blocked);
  if (prevBlocked !== blocked) {
    setPrevBlocked(blocked);
    if (blocked) setRevealed(false);
  }
  // `View profile` goes away when pressed: focus the current section link instead.
  const focusSections = useRef(false);
  useEffect(() => {
    if (!revealed || !focusSections.current) return;
    focusSections.current = false;
    const nav = document.querySelector<HTMLElement>(".pf-profile-page .pf-profile-tabs");
    const target = nav?.querySelector<HTMLElement>('[aria-current="page"]') ?? nav?.querySelector<HTMLElement>("a[href]");
    (target ?? document.getElementById(BLOCKED_NOTICE_TITLE_ID))?.focus();
  }, [revealed]);

  const ctx: ProfileOutletContext = { profile, isMe, reload };
  const showSections = !blocked || revealed;
  return (
    <div className="pf-container pf-page pf-profile-page">
      <ProfileHeader profile={profile} isMe={isMe} />
      {blocked && (
        <BlockedNotice
          username={profile.user.username}
          revealed={revealed}
          onView={() => {
            focusSections.current = true;
            setRevealed(true);
          }}
        />
      )}
      {/* Always the same tree, so an unblock doesn't remount the open section. */}
      <BlockRevealProvider enabled={blocked && revealed}>
        {/* F042b: the header's Block covers this user's items; other people's items keep theirs. */}
        <ProfileBlockScope userId={profile.user.id}>
          {showSections && <ProfileTabs profile={profile} />}
          {showSections && <Outlet context={ctx} />}
        </ProfileBlockScope>
      </BlockRevealProvider>
    </div>
  );
}

/** `/me` (inside RequireAuth): the signed-in user's profile. */
export function MyProfileRedirect() {
  const { user } = useAuth();
  if (!user) return null;
  return <Navigate to={profilePath(user.username)} replace />;
}
