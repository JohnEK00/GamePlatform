// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";

/** One "On this page" entry: the id of the heading to jump to and the link text. */
export type OnThisPageItem = { id: string; label: string };

/**
 * In-page navigation that works under BrowserRouter and HashRouter alike: scroll to and focus the target instead of
 * changing `location.hash` (which a HashRouter would treat as a route). Modified clicks keep the browser default.
 * A target that isn't focusable yet gets `tabindex="-1"` so focus (and the screen reader) lands on it.
 */
export function jumpToHeading(e: MouseEvent<HTMLAnchorElement>, id: string) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const el = document.getElementById(id);
  if (!el) return;
  e.preventDefault();
  const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
}

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Review 17 D8 (audit L6): an "On this page" link list for long pages, like DocsPage's. Each link scrolls to and
 * focuses its heading (`jumpToHeading`).
 *
 * Some panels render nothing against an older server (Banner, Notifications, Blocked users on Settings), so only the
 * items whose target is in the page are listed. The list follows the page as panels appear or disappear.
 */
export function OnThisPage({ items, className }: { items: readonly OnThisPageItem[]; className?: string }) {
  const navRef = useRef<HTMLElement>(null);
  const [presentIds, setPresentIds] = useState<readonly string[] | null>(null);
  // A stable key so a new `items` array with the same entries doesn't re-subscribe.
  const key = items.map((it) => it.id).join("\n");

  useLayoutEffect(() => {
    const ids = key ? key.split("\n") : [];
    const check = () => {
      const next = ids.filter((id) => document.getElementById(id) !== null);
      setPresentIds((prev) => (prev && sameIds(prev, next) ? prev : next));
    };
    check();
    const root = navRef.current?.parentElement;
    if (!root || typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(check);
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [key]);

  const shown = presentIds ? items.filter((it) => presentIds.includes(it.id)) : items;
  return (
    <nav ref={navRef} className={`pf-toc pf-panel${className ? ` ${className}` : ""}`} aria-label="On this page">
      <strong className="pf-toc__title">On this page</strong>
      <ul>
        {shown.map((it) => (
          <li key={it.id}>
            <a href={`#${it.id}`} onClick={(e) => jumpToHeading(e, it.id)}>
              {it.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
