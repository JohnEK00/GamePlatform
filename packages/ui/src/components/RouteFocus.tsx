import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import {
  isEditableElement,
  pageAnnouncement,
  ROUTE_ANNOUNCE_DELAY_MS,
  ROUTE_FOCUS_WAIT_MS,
  routeChangeKind,
  routeOutletKey,
} from "../routeFocus";

/**
 * F048: true inside Layout's route-focus manager. Pages read it through `useRouteFocusOptOut`, which does nothing
 * outside Layout (for example a page rendered on its own in a test).
 */
export const RouteFocusContext = createContext<boolean>(false);

/**
 * The identity of one committed navigation: React Router's location object. `location.key` is not enough, because a
 * hash history navigated by setting `window.location.hash` (the desktop native menu) leaves `history.state` null, so
 * every such location, like the initial one, has the key `"default"`. The router creates a new location object for
 * every navigation and keeps it across re-renders, and Layout and the pages read the same object from the context.
 */
type NavId = object;

/**
 * Navigations whose page moves focus itself, with a mount count. There is one Layout per app, so one registry is
 * enough; entries are removed when the page unmounts or the condition turns off.
 */
const optOuts = new WeakMap<NavId, number>();

function isOptedOut(nav: NavId): boolean {
  return (optOuts.get(nav) ?? 0) > 0;
}

/** F048: this page moves focus itself after this navigation (Layout announces the title instead). No-op outside Layout. */
export function useRouteFocusOptOut(active: boolean): void {
  const inLayout = useContext(RouteFocusContext);
  const nav: NavId = useLocation();
  // A layout effect, so the registration lands before the manager's passive effect and its mutation callbacks.
  useLayoutEffect(() => {
    if (!inLayout || !active) return;
    optOuts.set(nav, (optOuts.get(nav) ?? 0) + 1);
    return () => {
      const n = (optOuts.get(nav) ?? 1) - 1;
      if (n > 0) optOuts.set(nav, n);
      else optOuts.delete(nav);
    };
  }, [active, nav, inLayout]);
}

const MODAL_SELECTOR = '[aria-modal="true"]';

function mainElement(): HTMLElement | null {
  return document.getElementById("pf-main");
}

function modalOpen(): boolean {
  return document.querySelector(MODAL_SELECTOR) !== null;
}

/** A field inside `#pf-main` that has focus (the page focused it itself, e.g. `autoFocus`) keeps it. */
function editableFocusInMain(): boolean {
  const active = document.activeElement;
  const main = mainElement();
  return !!active && !!main && main.contains(active) && isEditableElement(active);
}

function focusQuietly(el: HTMLElement, addTabIndex: boolean) {
  if (addTabIndex && !el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
}

/**
 * Section 0.10: wait for the new page's h1 (or `.pf-empty`, which settles on `#pf-main`) and no open modal, then
 * focus it, or announce when focus may not move there. Returns the cancel function. `done` runs once when the routine
 * ends by itself (settled, deadline or user input).
 */
function runPageRoutine(currentNav: () => NavId, announce: () => void, done: () => void): () => void {
  let finished = false;
  let timer: number | undefined;
  let observer: MutationObserver | undefined;

  const stop = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timer);
    observer?.disconnect();
    document.removeEventListener("keydown", onInput, true);
    document.removeEventListener("pointerdown", onInput, true);
  };
  const end = () => {
    stop();
    done();
  };

  const settle = (target: HTMLElement, heading: boolean, blocked: boolean) => {
    end();
    const allowed = !blocked && !isOptedOut(currentNav()) && !editableFocusInMain();
    if (allowed) {
      focusQuietly(target, heading);
      // The screen reader reads the focused heading, so there is nothing to announce.
      if (heading) return;
    }
    announce();
  };

  const check = () => {
    if (finished) return;
    const main = mainElement();
    if (!main) return;
    const h1 = main.querySelector<HTMLElement>("h1");
    const target = h1 ?? (main.querySelector(".pf-empty") ? main : null);
    if (!target || modalOpen()) return;
    settle(target, !!h1, false);
  };

  function onInput() {
    // The user has taken over: no focus move and no announcement.
    end();
  }

  const onDeadline = () => {
    if (finished) return;
    const main = mainElement();
    if (!main) {
      end();
      announce();
      return;
    }
    settle(main, false, modalOpen());
  };

  timer = window.setTimeout(onDeadline, ROUTE_FOCUS_WAIT_MS);
  document.addEventListener("keydown", onInput, true);
  document.addEventListener("pointerdown", onInput, true);
  if (typeof MutationObserver === "function") {
    observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
  }
  check();
  return stop;
}

/** Section 0.11: keep focus on the section link that was followed, or restore it when that link is gone. */
function runSectionRoutine(nav: NavId) {
  if (isOptedOut(nav)) return;
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  const link = document.querySelector<HTMLElement>('nav.pf-profile-tabs a[aria-current="page"]');
  if (link) {
    focusQuietly(link, false);
    return;
  }
  const h1 = mainElement()?.querySelector<HTMLElement>("h1");
  if (h1) focusQuietly(h1, true);
}

type Routine = { kind: "page" | "section"; cancel: () => void };

type ManagerState = {
  /** The last location (navigation) handled; null before the first render's effect. */
  last: NavId | null;
  pathname: string;
  /** Set by the first PUSH or POP after the initial location; startup REPLACE redirects never count. */
  armed: boolean;
  routine: Routine | null;
  announceTimer: number | undefined;
};

/**
 * F048: Layout's route-focus manager (sections 0.9 to 0.11). Runs after every committed location change and returns
 * the text for `#pf-route-announcer`. Used by Layout only.
 */
export function useRouteFocusManager(): string {
  const location = useLocation();
  const navigationType = useNavigationType();
  const [text, setText] = useState("");
  const state = useRef<ManagerState>({ last: null, pathname: "", armed: false, routine: null, announceTimer: undefined });

  useEffect(() => {
    const s = state.current;
    return () => {
      s.routine?.cancel();
      s.routine = null;
      window.clearTimeout(s.announceTimer);
    };
  }, []);

  useEffect(() => {
    const s = state.current;
    // The same location object is the same navigation (a re-render, or StrictMode re-running the effect).
    if (s.last === location) return;
    const initial = s.last === null;
    s.last = location;
    const prev = s.pathname;
    s.pathname = location.pathname;
    if (initial) return;
    if (!s.armed) {
      if (navigationType === "REPLACE") return;
      s.armed = true;
    }
    const kind = routeChangeKind(prev, location.pathname);
    if (kind === "none") return;
    // A REPLACE that keeps the outlet key is the profile's canonical-case redirect (/u/Mia -> /u/mia): the page is the
    // same, so it neither announces nor starts a routine. A page routine still pending carries on and reads the
    // opt-out registry through `currentNav`, so it sees the replaced location.
    if (navigationType === "REPLACE" && routeOutletKey(prev) === routeOutletKey(location.pathname)) return;

    // A counting navigation cancels the pending routine and any pending announcement.
    const pagePending = s.routine?.kind === "page";
    s.routine?.cancel();
    s.routine = null;
    window.clearTimeout(s.announceTimer);
    setText("");

    const announce = () => {
      window.clearTimeout(s.announceTimer);
      setText("");
      // Read the title after the delay, once the page's useDocumentTitle effect has run.
      s.announceTimer = window.setTimeout(() => setText(pageAnnouncement(document.title)), ROUTE_ANNOUNCE_DELAY_MS);
    };
    const nav: NavId = location;

    // A section change while a page routine is pending (e.g. a section link followed before the profile's h1
    // rendered) restarts it as a page routine.
    if (kind === "section" && !pagePending) {
      runSectionRoutine(nav);
      announce();
      return;
    }
    const routine: Routine = { kind: "page", cancel: () => {} };
    s.routine = routine;
    // Any later counting navigation cancels this routine, so the last handled location is this navigation or a
    // canonical-case replace of it.
    routine.cancel = runPageRoutine(() => s.last ?? nav, announce, () => {
      if (s.routine === routine) s.routine = null;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  return text;
}
