import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LINK_COPIED_MS } from "../share";
import { useCopyLink } from "./useCopyLink";

export type CopyLinkButtonProps = {
  /** The absolute URL to copy (see `appShareUrl` / `profileShareUrl`). */
  url: string;
  /** Idle button text. */
  label?: string;
  className?: string;
  /**
   * Where the fallback field ("Copy this link") is rendered when the clipboard is unavailable. Defaults to right
   * after the button; pass an element (e.g. a slot after an actions row) to render it there instead.
   */
  fallbackContainer?: HTMLElement | null;
};

/**
 * F028: "🔗 Copy link". Writes `url` to the clipboard; shows "Link copied" for {@link LINK_COPIED_MS} and announces it
 * politely. Without a clipboard (or on a rejected write) it shows a read-only, focused and selected field instead.
 */
export function CopyLinkButton({ url, label = "Copy link", className = "pf-btn pf-btn--ghost pf-btn--sm", fallbackContainer }: CopyLinkButtonProps) {
  const [copied, setCopied] = useState(false);
  const [live, setLive] = useState({ n: 0, text: "" });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // F056 section 0.6: the clipboard write and the fallback field are shared with the item actions menu.
  const { copy: write, fallback: field } = useCopyLink(url);

  useEffect(() => () => clearTimeout(timer.current), []);

  // A different URL (another profile) resets the button (the hook resets the field).
  useEffect(() => {
    clearTimeout(timer.current);
    setCopied(false);
  }, [url]);

  const copy = async () => {
    const ok = await write();
    clearTimeout(timer.current);
    if (ok) {
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), LINK_COPIED_MS);
      setLive((l) => ({ n: l.n + 1, text: "Link copied" }));
    } else {
      setCopied(false);
    }
  };

  return (
    <>
      <button type="button" className={className} onClick={() => void copy()}>
        <span aria-hidden="true">🔗</span> {copied ? "Link copied" : label}
      </button>
      <span className="pf-sr-only" role="status" aria-live="polite" aria-atomic="true">
        <span key={live.n}>{live.text}</span>
      </span>
      {field && (fallbackContainer ? createPortal(field, fallbackContainer) : field)}
    </>
  );
}
