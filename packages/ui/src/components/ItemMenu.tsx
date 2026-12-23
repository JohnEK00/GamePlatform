// F056 section 0.5: the More actions menu of a post, a post reply or a comment (ASCII-only source).
import { Fragment, useCallback, useLayoutEffect, useState, type JSX, type Ref } from "react";
import { itemMenuLabel, MORE_ACTIONS_GLYPH, moreActionsLabel, type ItemMenuKind } from "../itemMenu";
import { useMenuButton } from "./useMenuButton";

export type ItemMenuEntry = {
  /** React key; unique in the menu. */
  key: string;
  /** Visible text (the name starts with it, WCAG 2.5.3). */
  text: string;
  ariaLabel?: string;
  className?: string;
  id?: string;
  haspopup?: "dialog";
  /** aria-busy while a request is in flight (comment pin and lock). */
  busy?: boolean;
  /** aria-disabled (post pin while busy). The item stays focusable. */
  ariaDisabled?: boolean;
  onSelect: () => void;
};

export type ItemMenuProps = {
  kind: ItemMenuKind;
  /** The item author's display name (falls back to the username). */
  authorName: string;
  /** Groups in order; empty groups are skipped; a separator goes between non-empty groups. */
  groups: ItemMenuEntry[][];
  /** The button's id (comments pass `more-btn-{c.id}`). */
  buttonId?: string;
  /** The button element, for focus return (F053 editor, Comments). */
  buttonRef?: Ref<HTMLButtonElement>;
};

/** Room kept below the menu before it flips up (px). */
const PLACEMENT_MARGIN = 8;
/** --pf-header-h when CSS isn't loaded (tests). */
const HEADER_FALLBACK = 64;

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

/**
 * The `...` button at the end of an item's actions row and its menu (APG menu button through `useMenuButton`). The
 * menu is rendered only while open, inside the item (no portal), and opens upward when there is no room below.
 * Choosing an entry closes the menu, focuses the button, then runs the entry's `onSelect`.
 */
export function ItemMenu({ kind, authorName, groups, buttonId, buttonRef }: ItemMenuProps): JSX.Element | null {
  const menu = useMenuButton({ focusOnPointerOpen: true });
  const { open, choose, rootRef, menuRef } = menu;
  const hookButtonRef = menu.buttonRef;
  const [up, setUp] = useState(false);

  const setButton = useCallback(
    (el: HTMLButtonElement | null) => {
      hookButtonRef.current = el;
      assignRef(buttonRef, el);
    },
    [hookButtonRef, buttonRef],
  );

  // Section 0.5: flip the menu up when it doesn't fit below the button and there is more room above.
  useLayoutEffect(() => {
    if (!open) {
      setUp(false);
      return;
    }
    const btn = hookButtonRef.current;
    const el = menuRef.current;
    if (!btn || !el || typeof window === "undefined") return;
    const rect = btn.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    // The sticky header covers the top of the viewport: the room above starts under it.
    const header =
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pf-header-h")) || HEADER_FALLBACK;
    const above = rect.top - header;
    setUp(below < el.scrollHeight + PLACEMENT_MARGIN && above > below);
  }, [open, hookButtonRef, menuRef]);

  const visible = groups.filter((g) => g.length > 0);
  if (!visible.length) return null;

  return (
    <div className="pf-itemmenu" ref={rootRef}>
      <button
        ref={setButton}
        type="button"
        id={buttonId}
        className="pf-itemmenu__btn"
        aria-label={moreActionsLabel(kind, authorName)}
        {...menu.buttonProps}
      >
        <span aria-hidden="true">{MORE_ACTIONS_GLYPH}</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          className={`pf-itemmenu__menu${up ? " pf-itemmenu__menu--up" : ""}`}
          aria-label={itemMenuLabel(kind, authorName)}
          {...menu.menuProps}
        >
          {visible.map((group, gi) => (
            <Fragment key={group[0].key}>
              {gi > 0 && <hr role="separator" />}
              {group.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  id={entry.id}
                  className={entry.className}
                  aria-label={entry.ariaLabel}
                  aria-haspopup={entry.haspopup}
                  aria-busy={entry.busy || undefined}
                  aria-disabled={entry.ariaDisabled || undefined}
                  onClick={() => choose(entry.onSelect)}
                >
                  {entry.text}
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
