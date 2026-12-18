// F046 section 0.10: username suggestions after `@` in the post, reply and comment composers.
// Kept ASCII-only (like mentions.ts).
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { isApiError, type ApiClient } from "../api/client";
import type { MentionSuggestion } from "../api/types";
import { useApi } from "../context/config";
import {
  applyMention,
  distinctMentionCount,
  isValidMentionSuggestion,
  MENTION_CAP_HINT,
  MENTION_FOLLOWING_TEXT,
  MENTION_LIST_LABEL,
  MENTION_SUGGEST_DEBOUNCE_MS,
  MENTION_SUGGEST_LIMIT,
  MENTIONS_MAX,
  mentionQueryAt,
  mentionsFoundText,
  type MentionQuery,
} from "../mentions";
import { useBlocks } from "./Block";
import { Avatar } from "./common";

/** Clients whose server answered 404 (no F046): autocomplete stays off for the session. */
const unsupportedClients = new WeakSet<ApiClient>();

export type UseMentionAutocompleteOptions = {
  /** The composer's textarea (read for the caret; focused and given the caret after an insert). */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** The textarea's current (controlled) value. */
  value: string;
  /** The composer's normal change path: an insert calls it with the new text. */
  onChange: (value: string) => void;
  /** Default true. False: no suggestions (the hint still shows). */
  enabled?: boolean;
};

export type MentionTextareaProps = {
  "aria-autocomplete": "list";
  "aria-controls"?: string;
  "aria-activedescendant"?: string;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onKeyUp: () => void;
  onSelect: () => void;
  onClick: () => void;
  onFocus: () => void;
  onBlur: () => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
};

export type MentionAutocomplete = {
  /** Spread on the textarea. When the composer has its own `onKeyDown`, call {@link handleKeyDown} first instead. */
  textareaProps: MentionTextareaProps;
  /**
   * The list's keyboard handling. Returns true when the key was used by the open list (the composer's own handling,
   * e.g. Escape-to-cancel, must not run then).
   */
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Render right after the textarea, inside a `.pf-mention-field` wrapper: the listbox and the live region. */
  list: ReactNode;
  /** The cap hint (`p.pf-mention-hint`) or null. */
  hint: ReactNode;
  /** The hint's id while it shows (add it to the textarea's `aria-describedby`), else null. */
  hintId: string | null;
  /** The list is open. */
  open: boolean;
};

type Results = { query: string; items: MentionSuggestion[] };

const keyOf = (q: MentionQuery | null) => (q ? `${q.start}:${q.query}` : "");

/**
 * F046 section 0.10. The textarea keeps its native textbox role; it gets `aria-autocomplete="list"` and, while the list
 * is open, `aria-controls` and `aria-activedescendant`. Requests are debounced (150 ms), cached per lowercased query,
 * sequenced (an older response is ignored and its request aborted), and silently close the list on errors; a 404 turns
 * autocomplete off for the session. Users in the block store are dropped.
 */
export function useMentionAutocomplete({ textareaRef, value, onChange, enabled = true }: UseMentionAutocompleteOptions): MentionAutocomplete {
  const api = useApi();
  const blocks = useBlocks();
  const uid = useId();
  const listId = `${uid}-mentions`;
  const hintId = `${uid}-mention-hint`;

  const [ctx, setCtx] = useState<MentionQuery | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [results, setResults] = useState<Results | null>(null);
  const [unsupported, setUnsupported] = useState(() => unsupportedClients.has(api));
  const [activeFor, setActiveFor] = useState<{ key: string; index: number }>({ key: "", index: 0 });

  const composing = useRef(false);
  const cache = useRef(new Map<string, MentionSuggestion[]>());
  const seq = useRef(0);
  const inflight = useRef<AbortController | null>(null);
  const pendingCaret = useRef<{ text: string; caret: number } | null>(null);

  /** Re-reads the caret: the trigger holds only for a focused textarea with a collapsed caret and no composition. */
  const evaluate = useCallback(() => {
    const el = textareaRef.current;
    let next: MentionQuery | null = null;
    if (el && !composing.current && el.ownerDocument.activeElement === el && el.selectionStart === el.selectionEnd) {
      next = mentionQueryAt(el.value, el.selectionStart ?? 0);
    }
    const key = keyOf(next);
    setCtx((prev) => (keyOf(prev) === key ? prev : next));
    // An Escape (or an insert) keeps the list closed until the query text changes.
    setDismissed((d) => (d !== null && d !== key ? null : d));
  }, [textareaRef]);

  // After every value change: place the caret after an insert, then re-evaluate the trigger.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    const pending = pendingCaret.current;
    if (el && pending && el.value === pending.text) {
      pendingCaret.current = null;
      if (el.ownerDocument.activeElement !== el) el.focus();
      try {
        el.setSelectionRange(pending.caret, pending.caret);
      } catch {
        /* not supported */
      }
    }
    evaluate();
  }, [value, evaluate, textareaRef]);

  const ctxKey = keyOf(ctx);
  const isDismissed = !!ctx && dismissed === ctxKey;

  const query = enabled && !unsupported && ctx && !isDismissed ? ctx.query : null;
  const queryLower = query === null ? null : query.toLowerCase();

  useEffect(() => {
    // Any newer query (or none) makes older responses stale.
    const mine = ++seq.current;
    inflight.current?.abort();
    inflight.current = null;
    if (queryLower === null || query === null) {
      setResults(null);
      return;
    }
    const cached = cache.current.get(queryLower);
    if (cached) {
      setResults({ query: queryLower, items: cached });
      return;
    }
    const timer = setTimeout(() => {
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      inflight.current = ctrl;
      api.mentionSuggestions(query, ctrl?.signal).then(
        (r) => {
          if (mine !== seq.current) return;
          inflight.current = null;
          const items = r && Array.isArray(r.items) ? r.items.filter(isValidMentionSuggestion).slice(0, MENTION_SUGGEST_LIMIT) : [];
          cache.current.set(queryLower, items);
          setResults({ query: queryLower, items });
        },
        (e: unknown) => {
          if (mine !== seq.current) return;
          inflight.current = null;
          if (isApiError(e) && e.status === 404) {
            unsupportedClients.add(api);
            setUnsupported(true);
          }
          setResults(null);
        },
      );
    }, MENTION_SUGGEST_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `query` only differs from `queryLower` in case; the request uses the latest typed form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, queryLower]);

  // Abort on unmount.
  useEffect(
    () => () => {
      seq.current++;
      inflight.current?.abort();
    },
    [],
  );

  const items = useMemo(
    () => (results ? results.items.filter((s) => !blocks.isBlocked(s.user.id)) : []),
    [results, blocks],
  );
  const open = query !== null && items.length > 0;
  const listKey = open ? `${results!.query}|${items.map((s) => s.user.id).join(",")}` : "";
  const active = open && activeFor.key === listKey ? Math.min(activeFor.index, items.length - 1) : 0;
  const optionId = (i: number) => `${listId}-opt-${i}`;

  const close = () => {
    if (ctx) setDismissed(ctxKey);
  };

  const insert = (s: MentionSuggestion) => {
    const el = textareaRef.current;
    if (!el || !ctx) return;
    const end = ctx.start + 1 + ctx.query.length;
    const r = applyMention(el.value, ctx.start, end, s.user.username);
    pendingCaret.current = r;
    // The inserted name itself would match again when no space was added: keep the list closed for it.
    setDismissed(`${ctx.start}:${s.user.username}`);
    onChange(r.text);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
        e.preventDefault();
        const n = items.length;
        const next = e.key === "ArrowDown" ? (active + 1) % n : (active - 1 + n) % n;
        setActiveFor({ key: listKey, index: next });
        return true;
      }
      case "Enter":
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
        e.preventDefault();
        insert(items[active]);
        return true;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        close();
        return true;
      case "Tab":
        // Focus moves as usual; the list just closes.
        close();
        return false;
      default:
        return false;
    }
  };

  const textareaProps: MentionTextareaProps = {
    "aria-autocomplete": "list",
    ...(open ? { "aria-controls": listId, "aria-activedescendant": optionId(active) } : {}),
    onKeyDown: (e) => {
      handleKeyDown(e);
    },
    onKeyUp: evaluate,
    onSelect: evaluate,
    onClick: evaluate,
    onFocus: evaluate,
    onBlur: () => setCtx(null),
    onCompositionStart: () => {
      composing.current = true;
      setCtx(null);
    },
    onCompositionEnd: () => {
      composing.current = false;
      evaluate();
    },
  };

  const list = (
    <>
      {open && (
        <ul id={listId} className="pf-mention-list" role="listbox" aria-label={MENTION_LIST_LABEL}>
          {items.map((s, i) => (
            <li
              key={s.user.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              className="pf-mention-list__option"
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(s)}
            >
              <Avatar user={s.user} size={24} />
              <span className="pf-mention-list__name">{s.user.displayName || s.user.username}</span>
              <span className="pf-mention-list__handle">@{s.user.username}</span>
              {s.following === true && <span className="pf-badge pf-mention-list__badge">{MENTION_FOLLOWING_TEXT}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="pf-sr-only" aria-live="polite" aria-atomic="true">
        {open ? mentionsFoundText(items.length) : ""}
      </div>
    </>
  );

  const showHint = distinctMentionCount(value) > MENTIONS_MAX;
  const hint = showHint ? (
    <p id={hintId} className="pf-mention-hint pf-small">
      {MENTION_CAP_HINT}
    </p>
  ) : null;

  return { textareaProps, handleKeyDown, list, hint, hintId: showHint ? hintId : null, open };
}

/** Joins `aria-describedby` ids, skipping empty ones. */
export function describedBy(...ids: (string | null | undefined | false)[]): string | undefined {
  const out = ids.filter((x): x is string => typeof x === "string" && x.length > 0);
  return out.length ? out.join(" ") : undefined;
}
