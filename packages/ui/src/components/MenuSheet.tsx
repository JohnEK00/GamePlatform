import { useEffect, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../context/auth";
import { ACCOUNT_ITEMS, accountLinkCurrent, SHEET_GROUPS, visibleItems, type NavItem } from "../nav";
import { Avatar, Spinner } from "./common";
import { useCollectionsSupported } from "./collectionsSupport";
import { SearchBox } from "./SearchBox";
import { useModal } from "./useModal";

/** Locks page scrolling (on <html>) while mounted; restores the previous inline value. */
function useScrollLock() {
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = prev;
    };
  }, []);
}

function Group({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <>
      <p className="pf-sheet__group" id={`pf-sheet-${id}`}>
        {label}
      </p>
      <ul aria-labelledby={`pf-sheet-${id}`}>{children}</ul>
    </>
  );
}

/**
 * F034: the narrow-screen menu (a modal dialog docked right). Mounted only while open; `onClose` unmounts it.
 * Focus, Tab trap and Escape come from useModal; route changes close it from Header.
 */
export function MenuSheet({ onClose }: { onClose: () => void }) {
  const { user, loading, logout } = useAuth();
  const collections = useCollectionsSupported();
  const location = useLocation();
  const ref = useModal<HTMLDivElement>(true, onClose);
  useScrollLock();

  const ctx = { signedIn: !!user, admin: user?.role === "admin", collections };
  const next = encodeURIComponent(location.pathname + location.search);
  const onAuthPage = location.pathname === "/login" || location.pathname === "/register";
  const name = user ? user.displayName || user.username : "";

  const navGroup = (key: string, label: string, items: readonly NavItem[]) => (
    <Group key={key} id={key} label={label}>
      {visibleItems(items, ctx).map((it) => (
        <li key={it.id}>
          <NavLink to={it.to} onClick={onClose}>
            {it.label}
          </NavLink>
        </li>
      ))}
    </Group>
  );
  const mainGroups = SHEET_GROUPS.filter((g) => g.key !== "arcade");
  const arcade = SHEET_GROUPS.find((g) => g.key === "arcade");

  return (
    <div className="pf-sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div id="pf-menu-sheet" className="pf-sheet" role="dialog" aria-modal="true" aria-labelledby="pf-menu-sheet-title" ref={ref}>
        <div className="pf-sheet__head">
          <h2 id="pf-menu-sheet-title" className="pf-sheet__title">
            Menu
          </h2>
          <button type="button" className="pf-iconbtn" aria-label="Close menu" data-autofocus onClick={onClose}>
            {"✕"}
          </button>
        </div>

        <SearchBox onDone={onClose} />

        {user && (
          <Link to="/me" className="pf-sheet__me" onClick={onClose}>
            <Avatar user={user} size={40} />
            <span className="pf-sheet__me-text">
              <span className="pf-sheet__me-name">{name}</span>
              <span className="pf-muted pf-small pf-sheet__me-user">@{user.username}</span>
            </span>
          </Link>
        )}

        <nav aria-label="Main">{mainGroups.map((g) => navGroup(g.key, g.label, g.items))}</nav>

        {user && (
          <nav aria-label="Account">
            <Group id="you" label="You">
              {visibleItems(ACCOUNT_ITEMS, ctx).map((it) => (
                <li key={it.id}>
                  <Link
                    to={it.to}
                    onClick={onClose}
                    className={accountLinkCurrent(it.id, location.pathname, user.username) ? "active" : undefined}
                    aria-current={accountLinkCurrent(it.id, location.pathname, user.username) ? "page" : undefined}
                  >
                    {it.label}
                  </Link>
                </li>
              ))}
            </Group>
          </nav>
        )}

        {arcade && <nav aria-label="Site">{navGroup(arcade.key, arcade.label, arcade.items)}</nav>}

        <div className="pf-sheet__foot">
          {loading ? (
            <Spinner size={18} label="Checking session" />
          ) : user ? (
            <button
              type="button"
              className="pf-btn pf-btn--ghost"
              onClick={() => {
                onClose();
                logout();
              }}
            >
              Log out
            </button>
          ) : (
            <>
              <Link to={onAuthPage ? "/login" : `/login?next=${next}`} className="pf-btn pf-btn--ghost">
                Log in
              </Link>
              <Link to={onAuthPage ? "/register" : `/register?next=${next}`} className="pf-btn pf-btn--primary">
                Sign up
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
