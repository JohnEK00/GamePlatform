// F038 (spec section 0.12): the description (alt text) dialog of a composer image tile.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { altTextLength, normalizeAltText, POST_IMAGE_ALT_MAX, validateAltText } from "../posts";
import { Alert } from "./common";
import { useModal } from "./useModal";

const DOT = String.fromCodePoint(0xb7);

export const ALT_TEXT_HINT = "Say what the image shows for people who can't see it. Up to 400 characters.";

export type AltTextDialogProps = {
  /** 1-based image number (the title). */
  index: number;
  /** The tile's preview URL (an object URL or the server thumbnail). */
  previewUrl: string | null;
  /** The current description ("" = none). */
  initialAlt: string;
  /** Called with the trimmed description ("" removes it); the dialog closes itself afterwards. */
  onSave: (alt: string) => void;
  onClose: () => void;
};

/** Counter text: `{n} / 400`, or `{n} / 400 {DOT} {over} too many` (DOT = U+00B7). */
export function altTextCounter(n: number): string {
  return n > POST_IMAGE_ALT_MAX ? `${n} / ${POST_IMAGE_ALT_MAX} ${DOT} ${n - POST_IMAGE_ALT_MAX} too many` : `${n} / ${POST_IMAGE_ALT_MAX}`;
}

/** `Describe image {k}`: a one-line description, saved on the tile (never sent until Post). */
export function AltTextDialog({ index, previewUrl, initialAlt, onSave, onClose }: AltTextDialogProps) {
  const uid = useId();
  const [value, setValue] = useState(() => normalizeAltText(initialAlt));
  const [error, setError] = useState<string | null>(null);
  const ref = useModal<HTMLDivElement>(true, onClose);
  const n = altTextLength(value);
  const over = n > POST_IMAGE_ALT_MAX;

  const save = () => {
    if (over) return;
    const problem = validateAltText(value);
    if (problem) {
      setError(problem);
      return;
    }
    onSave(value.trim());
    onClose();
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      save();
    }
  };

  return (
    <div className="pf-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pf-modal pf-alt-dialog" role="dialog" aria-modal="true" aria-labelledby={`${uid}-title`} ref={ref}>
        <h2 id={`${uid}-title`}>Describe image {index}</h2>
        <form className="pf-alt-dialog__form" onSubmit={onSubmit} noValidate>
          {previewUrl ? <img className="pf-alt-dialog__preview" src={previewUrl} alt="" /> : null}
          <label className="pf-label" htmlFor={`${uid}-alt`}>
            Description
          </label>
          <textarea
            id={`${uid}-alt`}
            className="pf-input"
            rows={3}
            value={value}
            data-autofocus
            aria-describedby={`${uid}-hint ${uid}-count`}
            onChange={(e) => {
              setValue(normalizeAltText(e.target.value));
              if (error) setError(null);
            }}
            onKeyDown={onKeyDown}
          />
          <p className="pf-field__hint" id={`${uid}-hint`}>
            {ALT_TEXT_HINT}
          </p>
          <span className={`pf-post-composer__count${over ? " is-over" : ""}`} id={`${uid}-count`}>
            {altTextCounter(n)}
          </span>
          {error && <Alert>{error}</Alert>}
          <div className="pf-modal__actions">
            <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="pf-btn pf-btn--primary" disabled={over}>
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
