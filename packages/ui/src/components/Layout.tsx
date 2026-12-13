import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Link, NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../context/auth";
import { usePlatform } from "../context/config";
import { ACCOUNT_ITEMS, accountLinkCurrent, FOOTER_COLUMNS, MAIN_NAV, visibleItems } from "../nav";
import { Avatar, Spinner } from "./common";
import { NotificationBell } from "./NotificationBell";
import { useCollectionsSupported } from "./collectionsSupport";
import { MenuSheet } from "./MenuSheet";
import { PageLoading } from "./PageStates";
import { RouteFocusContext, useRouteFocusManager } from "./RouteFocus";
import { SearchBox } from "./SearchBox";
import { routeOutletKey } from "../routeFocus";

export function Logo() {
  return (
    <Link to="/" className="pf-logo" aria-label="Pixelforge Arcade home">
      <svg viewBox="0 0 16 16" width="28" height="28" aria-hidden="true" shapeRendering="crispEdges">
        <rect x="2" y="9" width="12" height="3" fill="var(--pf-accent)" />
        <rect x="4" y="12" width="8" height="2" fill="var(--pf-accent-2)" />
        <rect x="6" y="3" width="4" height="6" fill="var(--pf-accent-2)" />
        <rect x="7" y="1" width="2" height="2" fill="var(--pf-accent)" />
        <rect x="3" y="6" width="2" height="2" fill="#ffd166" />
        <rect x="11" y="5" width="2" height="2" fill="#ffd166" />
      </svg>
      <span className="pf-logo__text">
        Pixelforge<span>Arcade</span>
      </span>
    </Link>
  );
}

/** F034 0.3: the account menu (wide only), APG menu-button keyboard pattern. */
function UserMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Which item to focus once the menu has rendered (keyboard opening only).
  const pendingFocus = useRef<"first" | "last" | null>(null);
  const location = useLocation();
  const collections = useCollectionsSupported();
  useEffect(() => setOpen(false), [location.pathname]);

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  const focusItem = (which: "first" | "last" | number) => {
    const list = items();
    if (!list.length) return;
    const i = which === "first" ? 0 : which === "last" ? list.length - 1 : ((which % list.length) + list.length) % list.length;
    list[i].focus();
  };

  useEffect(() => {
    if (!open || !pendingFocus.current) return;
    const which = pendingFocus.current;
    pendingFocus.current = null;
    focusItem(which);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btnRef.current?.focus();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;

  const openWith = (which: "first" | "last") => {
    if (open) {
      focusItem(which);
      return;
    }
    pendingFocus.current = which;
    setOpen(true);
  };

  const onButtonKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault();
        if (open) setOpen(false);
        else openWith("first");
        break;
      case "ArrowDown":
        e.preventDefault();
        openWith("first");
        break;
      case "ArrowUp":
        e.preventDefault();
        openWith("last");
        break;
      case "Tab":
        setOpen(false);
        break;
    }
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusItem(i + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        focusItem(i < 0 ? -1 : i - 1);
        break;
      case "Home":
        e.preventDefault();
        focusItem("first");
        break;
      case "End":
        e.preventDefault();
        focusItem("last");
        break;
      case "Tab":
        // Let focus move on from the button (menu items are not Tab stops), then close.
        btnRef.current?.focus();
        setOpen(false);
        break;
    }
  };

  const onLogout = () => {
    const btn = btnRef.current;
    flushSync(() => {
      setOpen(false);
      logout();
    });
    if (btn && btn.isConnected) btn.focus();
    else document.getElementById("pf-main")?.focus();
  };

  const name = user.displayName || user.username;
  const visible = visibleItems(ACCOUNT_ITEMS, { signedIn: true, admin: user.role === "admin", collections });

  return (
    <div className="pf-usermenu" ref={ref}>
      <button
        ref={btnRef}
        type="button"
        className="pf-usermenu__btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "pf-usermenu" : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onButtonKeyDown}
      >
        <Avatar user={user} size={30} />
        <span className="pf-usermenu__name">{name}</span>
        <span aria-hidden="true">{"▾"}</span>
      </button>
      {open && (
        <div id="pf-usermenu" className="pf-usermenu__menu" role="menu" ref={menuRef} onKeyDown={onMenuKeyDown}>
          {visible.map((it) => {
            const current = accountLinkCurrent(it.id, location.pathname, user.username);
            // Review 13 L4: close on every choice, not only on a pathname change. For the current page the
            // pathname stays put, so also return focus to the button (the item is about to unmount).
            const onChoose = () => {
              setOpen(false);
              if (current) btnRef.current?.focus();
            };
            return (
              <Link
                key={it.id}
                role="menuitem"
                tabIndex={-1}
                to={it.to}
                aria-current={current ? "page" : undefined}
                className={current ? "active" : undefined}
                onClick={onChoose}
              >
                {it.label}
              </Link>
            );
          })}
          <hr role="separator" />
          <button role="menuitem" type="button" tabIndex={-1} onClick={onLogout}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}

/** Below this width the main nav collapses behind the ☰ toggle (keep in sync with styles.css). */
export const HEADER_COLLAPSE_QUERY = "(max-width: 860px)";

function subscribeMedia(query: string) {
  return (cb: () => void) => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
    const mq = window.matchMedia(query);
    // Safari < 14 only has addListener.
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    }
    mq.addListener?.(cb);
    return () => mq.removeListener?.(cb);
  };
}

/** True while `query` matches (false where matchMedia is unavailable, e.g. jsdom). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useMemo(() => subscribeMedia(query), [query]);
  return useSyncExternalStore(
    subscribe,
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}

export function Header() {
  const { user, loading } = useAuth();
  // The bell lives where it is seen, so DOM (Tab) order matches visual order at every width (review 4, L5):
  // narrow: in the header row before ☰; wide: inside the nav, just before the actions.
  const collapsed = useMediaQuery(HEADER_COLLAPSE_QUERY);
  const location = useLocation();
  // F034 0.5: the narrow menu sheet. Closed by any route change and when the layout turns wide.
  const [sheetOpen, setSheetOpen] = useState(false);
  useEffect(() => setSheetOpen(false), [location.pathname, location.search]);
  useEffect(() => {
    if (!collapsed) setSheetOpen(false);
  }, [collapsed]);
  const next = encodeURIComponent(location.pathname + location.search);
  const onAuthPage = location.pathname === "/login" || location.pathname === "/register";
  const loginTo = onAuthPage ? "/login" : `/login?next=${next}`;
  const registerTo = onAuthPage ? "/register" : `/register?next=${next}`;
  const mainNav = visibleItems(MAIN_NAV, { signedIn: !!user, admin: user?.role === "admin", collections: false });

  return (
    <>
      <header className="pf-header">
        <div className="pf-header__inner pf-container">
          <Logo />
          {collapsed ? (
            <>
              <NotificationBell />
              {!user && !loading && (
                <Link to={loginTo} className="pf-btn pf-btn--ghost pf-btn--sm">
                  Log in
                </Link>
              )}
              <button
                type="button"
                className="pf-iconbtn pf-header__toggle"
                aria-label="Menu"
                aria-haspopup="dialog"
                aria-expanded={sheetOpen}
                aria-controls={sheetOpen ? "pf-menu-sheet" : undefined}
                onClick={() => setSheetOpen((o) => !o)}
              >
                {"☰"}
              </button>
            </>
          ) : (
            <div id="pf-mainnav" className="pf-header__nav">
              <nav aria-label="Main">
                {mainNav.map((it) => (
                  <NavLink key={it.id} to={it.to}>
                    {it.label}
                  </NavLink>
                ))}
              </nav>
              <SearchBox />
              <NotificationBell />
              <div className="pf-header__actions">
                {loading ? (
                  <Spinner size={18} label="Checking session" />
                ) : user ? (
                  <>
                    <Link to="/upload" className="pf-btn pf-btn--primary pf-btn--sm">
                      + Upload
                    </Link>
                    <UserMenu />
                  </>
                ) : (
                  <>
                    <Link to={loginTo} className="pf-btn pf-btn--ghost pf-btn--sm">
                      Log in
                    </Link>
                    <Link to={registerTo} className="pf-btn pf-btn--primary pf-btn--sm">
                      Sign up
                    </Link>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </header>
      {collapsed && sheetOpen && <MenuSheet onClose={() => setSheetOpen(false)} />}
    </>
  );
}

export function Footer() {
  const platform = usePlatform();
  return (
    <footer className="pf-footer">
      <div className="pf-container pf-footer__inner">
        <div className="pf-footer__brand">
          <p>
            <strong>Pixelforge Arcade</strong>
            {platform.name ? ` · ${platform.name}` : ""}
          </p>
          <p className="pf-muted">Forge games, play games.</p>
        </div>
        <nav aria-label="Footer" className="pf-footer__nav">
          {FOOTER_COLUMNS.map((col) => (
            <div key={col.key} className="pf-footer__col">
              <p className="pf-footer__heading" id={`pf-footer-${col.key}`}>
                {col.label}
              </p>
              <ul aria-labelledby={`pf-footer-${col.key}`}>
                {col.links.map((l) => (
                  <li key={l.to}>
                    {l.exact ? (
                      <NavLink to={l.to} end>
                        {l.label}
                      </NavLink>
                    ) : (
                      <Link to={l.to}>{l.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </footer>
  );
}

export function Layout() {
  const location = useLocation();
  useEffect(() => {
    window.scrollTo?.({ top: 0 });
  }, [location.pathname]);
  // F048: focus the new page's h1 after a navigation, or announce its title (declared after the scroll effect).
  const announcement = useRouteFocusManager();
  return (
    <div className="pf-app">
      <a href="#pf-main" className="pf-skiplink" onClick={(e) => {
        e.preventDefault();
        document.getElementById("pf-main")?.focus();
      }}>
        Skip to content
      </a>
      <Header />
      <RouteFocusContext.Provider value={true}>
        <main id="pf-main" className="pf-main" tabIndex={-1}>
          {/* F048: a page change always mounts a fresh page; profile sections share the shell's key. */}
          <Outlet key={routeOutletKey(location.pathname)} />
        </main>
      </RouteFocusContext.Provider>
      <Footer />
      <p id="pf-route-announcer" className="pf-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
    </div>
  );
}

/** Redirects to /login?next=… when not signed in. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <PageLoading />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}
