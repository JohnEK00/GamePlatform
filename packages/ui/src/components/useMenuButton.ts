// F056 section 0.4: the APG menu-button keyboard, focus and close logic, shared by the F034 user menu and the item
// actions menu (ASCII-only source).
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useLocation } from "react-router-dom";

export type MenuButtonOptions = {
  /** The menu element's id (aria-controls). Default: a useId() value. UserMenu passes "pf-usermenu". */
  menuId?: string;
  /** Pointer opening (a click without a key) also focuses the first item. Default false (UserMenu); ItemMenu passes true. */
  focusOnPointerOpen?: boolean;
};

export type MenuButton = {
  open: boolean;
  menuId: string;
  /** The wrapper that holds the button and the menu (outside-mousedown test). */
  rootRef: RefObject<HTMLDivElement | null>;
  buttonRef: RefObject<HTMLButtonElement | null>;
  menuRef: RefObject<HTMLDivElement | null>;
  /** Spread on the button: aria-haspopup="menu", aria-expanded, aria-controls (only while open), onClick, onKeyDown. */
  buttonProps: {
    "aria-haspopup": "menu";
    "aria-expanded": boolean;
    "aria-controls": string | undefined;
    onClick: () => void;
    onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void;
  };
  /** Spread on the menu element: id, role="menu", onKeyDown. */
  menuProps: { id: string; role: "menu"; onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void };
  /** Close without moving focus. */
  close: () => void;
  /** Choosing an item: flushSync(close), focus the button (if connected), then run `action`. */
  choose: (action: () => void) => void;
};

type ActiveMenu = { close: () => void };

/** One open menu at a time (section 0.4): the menu that is open now, if any. */
let activeMenu: ActiveMenu | null = null;

export function useMenuButton(opts: MenuButtonOptions = {}): MenuButton {
  const autoId = useId();
  const menuId = opts.menuId ?? autoId;
  const focusOnPointerOpen = opts.focusOnPointerOpen === true;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Which item to focus once the menu has rendered.
  const pendingFocus = useRef<"first" | "last" | null>(null);
  const location = useLocation();

  const close = useCallback(() => setOpen(false), []);
  // This instance's identity in the one-open-menu slot.
  const self = useRef<ActiveMenu>({ close });

  // A route change closes the menu (F034).
  useEffect(() => setOpen(false), [location.pathname]);

  // Opening closes any other open menu; closing or unmounting frees the slot.
  useEffect(() => {
    if (!open) return;
    const me = self.current;
    if (activeMenu && activeMenu !== me) activeMenu.close();
    activeMenu = me;
    return () => {
      if (activeMenu === me) activeMenu = null;
    };
  }, [open]);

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
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const openWith = (which: "first" | "last") => {
    if (open) {
      focusItem(which);
      return;
    }
    pendingFocus.current = which;
    setOpen(true);
  };

  const onClick = () => {
    if (open) {
      setOpen(false);
      return;
    }
    pendingFocus.current = focusOnPointerOpen ? "first" : null;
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
        buttonRef.current?.focus();
        setOpen(false);
        break;
    }
  };

  const choose = (action: () => void) => {
    flushSync(() => setOpen(false));
    const btn = buttonRef.current;
    if (btn && btn.isConnected) btn.focus();
    action();
  };

  return {
    open,
    menuId,
    rootRef,
    buttonRef,
    menuRef,
    buttonProps: {
      "aria-haspopup": "menu",
      "aria-expanded": open,
      "aria-controls": open ? menuId : undefined,
      onClick,
      onKeyDown: onButtonKeyDown,
    },
    menuProps: { id: menuId, role: "menu", onKeyDown: onMenuKeyDown },
    close,
    choose,
  };
}
