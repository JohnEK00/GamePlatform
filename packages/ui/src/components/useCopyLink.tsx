// F056 section 0.6: the copy and fallback logic of `CopyLinkButton`, shared with the item actions menu (ASCII-only).
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

export type CopyLink = {
  /** Writes `url`; resolves true when copied, false when the fallback field was shown instead. */
  copy: () => Promise<boolean>;
  /** The "Copy this link" field (read-only, focused and selected on every failure), or null. */
  fallback: ReactNode;
};

/**
 * Copies `url` to the clipboard. Without a clipboard (or on a rejected write) it returns a read-only field with the
 * URL, which is focused and selected on every failure. A different `url` resets the field.
 */
export function useCopyLink(url: string): CopyLink {
  const uid = useId();
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Bumped on every failure so a repeated failure re-focuses the field.
  const [failures, setFailures] = useState(0);

  useEffect(() => {
    if (!failures) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [failures]);

  // A different URL (another profile or item) resets the field.
  useEffect(() => {
    setFallbackUrl(null);
  }, [url]);

  const copy = useCallback(async (): Promise<boolean> => {
    try {
      const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clip || typeof clip.writeText !== "function") throw new Error("Clipboard unavailable");
      await clip.writeText(url);
      setFallbackUrl(null);
      return true;
    } catch {
      setFallbackUrl(url);
      setFailures((n) => n + 1);
      return false;
    }
  }, [url]);

  const fallback = fallbackUrl ? (
    <div className="pf-field pf-copylink__fallback">
      <label className="pf-label pf-small" htmlFor={`${uid}-share`}>
        Copy this link
      </label>
      <input ref={inputRef} id={`${uid}-share`} className="pf-input pf-input--sm" readOnly value={fallbackUrl} onFocus={(e) => e.currentTarget.select()} />
    </div>
  ) : null;

  return { copy, fallback };
}
