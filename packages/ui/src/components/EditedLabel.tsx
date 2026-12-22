// F053 (spec section 0.12): the `Edited` label after a post's or reply's time.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import { editedTitle } from "../posts";
import { timeAgo } from "../util";

const DOT = String.fromCodePoint(0xb7);

export type EditedLabelProps = {
  /** The item's `editedAt`; nothing renders unless it is a non-empty string. */
  editedAt: string | null | undefined;
  /** `pf-post__edited` (post head) or `pf-post-reply__edited pf-small` (reply head); `pf-muted` is always added. */
  className?: string;
};

/**
 * ` {DOT} Edited` (DOT = U+00B7) with the edit time as a tooltip (`Edited {date and time}`) and for screen readers ("Edited 5 minutes
 * ago"). Plain text: there is no history to open, so it isn't a link or a button.
 */
export function EditedLabel({ editedAt, className = "pf-post__edited" }: EditedLabelProps) {
  if (typeof editedAt !== "string" || !editedAt) return null;
  return (
    <>
      <span aria-hidden="true">{` ${DOT} `}</span>
      <span className={`${className} pf-muted`}>
        <time dateTime={editedAt} title={editedTitle(editedAt)}>
          Edited
        </time>
        <span className="pf-sr-only">{` ${timeAgo(editedAt)}`}</span>
      </span>
    </>
  );
}
