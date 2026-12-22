// F056 section 0.5: the item actions menu's texts (pure; ASCII-only source).

export type ItemMenuKind = "post" | "reply" | "comment";

/** The More actions button's glyph (U+22EF MIDLINE HORIZONTAL ELLIPSIS), decorative. */
export const MORE_ACTIONS_GLYPH = String.fromCodePoint(0x22ef);

/** The `...` button's accessible name, e.g. `More actions for reply by Kai`. */
export const moreActionsLabel = (kind: ItemMenuKind, name: string) => `More actions for ${kind} by ${name}`;

/** The open menu's accessible name, e.g. `Actions for comment by Sam`. */
export const itemMenuLabel = (kind: ItemMenuKind, name: string) => `Actions for ${kind} by ${name}`;

/** The Report item's visible text, e.g. `Report post`. */
export const reportItemText = (kind: ItemMenuKind) => `Report ${kind}`;

/** The Report item's accessible name, e.g. `Report reply by Kai`. */
export const reportItemLabel = (kind: ItemMenuKind, name: string) => `Report ${kind} by ${name}`;

export const COPY_LINK_TEXT = "Copy link";
export const LINK_COPIED_TOAST = "Link copied";
