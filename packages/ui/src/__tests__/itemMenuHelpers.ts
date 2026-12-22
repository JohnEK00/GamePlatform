// F056: helpers for tests that reach controls inside an item's More actions menu.
import { fireEvent, screen, within } from "@testing-library/react";

type Scope = HTMLElement | Document;

function queries(scope?: Scope) {
  return scope && scope !== document ? within(scope as HTMLElement) : screen;
}

/** The More actions button whose accessible name is `label` (e.g. `More actions for post by Mia`). */
export function moreButton(label: string | RegExp, scope?: Scope): HTMLButtonElement {
  return queries(scope).getByRole("button", { name: label }) as HTMLButtonElement;
}

/** Opens the More actions menu named `label` (a click; ItemMenu then focuses the first item) and returns the menu. */
export function openItemMenu(label: string | RegExp, scope?: Scope): HTMLElement {
  const btn = moreButton(label, scope);
  if (btn.getAttribute("aria-expanded") !== "true") fireEvent.click(btn);
  const id = btn.getAttribute("aria-controls");
  const menu = id ? document.getElementById(id) : null;
  if (!menu) throw new Error(`menu for "${String(label)}" didn't open`);
  return menu;
}

/** Opens the menu and returns the menu item named `name`. */
export function menuItem(menuLabel: string | RegExp, name: string | RegExp, scope?: Scope): HTMLButtonElement {
  const menu = openItemMenu(menuLabel, scope);
  return within(menu).getByRole("menuitem", { name }) as HTMLButtonElement;
}

/** Opens the menu, then clicks the item named `name`. */
export function chooseMenuItem(menuLabel: string | RegExp, name: string | RegExp, scope?: Scope): void {
  fireEvent.click(menuItem(menuLabel, name, scope));
}

/** The visible texts of the open menu's items, in order. */
export function menuItemTexts(menu: HTMLElement): string[] {
  return Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => (el.textContent ?? "").trim());
}

const clipboardDesc = Object.getOwnPropertyDescriptor(navigator, "clipboard");

/** Replaces `navigator.clipboard` (undefined = no clipboard). Undo with `restoreClipboard()`. */
export function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

export function restoreClipboard(): void {
  if (clipboardDesc) Object.defineProperty(navigator, "clipboard", clipboardDesc);
  else delete (navigator as { clipboard?: unknown }).clipboard;
}

/** The texts of a menu's items, groups separated by "|" (the hr separators). */
export function menuShape(menu: HTMLElement): string[] {
  return Array.from(menu.children).map((el) => (el.tagName === "HR" ? "|" : (el.textContent ?? "").trim()));
}
