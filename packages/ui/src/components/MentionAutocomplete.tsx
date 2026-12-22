// F046 section 0.10: username suggestions after `@` in the post, reply and comment composers. F054 section 0.10: with
// `tags`, game tag suggestions after `#` (post, post edit and reply composers; not comments).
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
import type { MentionSuggestion, TagCount } from "../api/types";
import { useApi } from "../context/config";
import {
  applyHashtag,
  distinctHashtagCount,
  HASHTAGS_MAX,
  hashtagQueryAt,
  isValidTagSuggestion,
  TAG_CAP_HINT,
  TAG_LIST_LABEL,
  TAG_SUGGEST_LIMIT,
  tagsFoundText,
  tagSuggestionCountText,
} from "../hashtags";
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
} from "../mentions";
import { useBlocks } from "./Block";
import { Avatar } from "./common";

/** Clients whose server answered 404 (no F046): mention autocomplete stays off for the session. */
const unsupportedClients = new WeakSet<ApiClient>();
/** Clients whose server answered 404 to tag suggestions (no F054): tag suggestions stay off for the session. */
const tagUnsupportedClients = new WeakSet<ApiClient>();

export type UseMentionAutocompleteOptions = {
  /** The composer's textarea (read for the caret; focused and given the caret after an insert). */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** The textarea's current (controlled) value. */
  value: string;
  /** The composer's normal change path: an insert calls it with the new text. */
  onChange: (value: string) => void;
  /** Default true. False: no suggestions (the hints still show). */
  enabled?: boolean;
  /** F054: also suggest game tags after `#` and show the #tags cap hint. Default false (comments). */
  tags?: boolean;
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
  /** The cap hints (`p.pf-mention-hint`: people, then F054 #tags) or null. */
  hint: ReactNode;
  /** The ids of the hints that show, joined by one space (add it to the textarea's `aria-describedby`), else null. */
  hintId: string | null;
  /** The list is open. */
  open: boolean;
};

type TriggerKind = "mention" | "tag";
/** The trigger at the caret: `@name` or (F054) `#tag`. At most one holds at a caret. */
type Trigger = { kind: TriggerKind; start: number; query: string };

type Results = { kind: "mention"; query: string; items: MentionSuggestion[] } | { kind: "tag"; query: string; items: TagCount[] };

const keyOf = (q: Trigger | null) => (q ? `${q.kind}:${q.start}:${q.query}` : "");

/**
 * F046 section 0.10. The textarea keeps its native textbox role; it gets `aria-autocomplete="list"` and, while the list
 * is open, `aria-controls` and `aria-activedescendant`. Requests are debounced (150 ms), cached per lowercased query,
 * sequenced (an older response is ignored and its request aborted), and silently close the list on errors; a 404 turns
 * autocomplete off for the session. Users in the block store are dropped.
 *
 * F054 section 0.10: with `tags`, a `#` trigger suggests game tags the same way (`Suggested tags`), with its own cache
 * and its own 404 switch (mentions keep working), and a second cap hint above 5 distinct #tags.
 */
export function useMentionAutocomplete({ textareaRef, value, onChange, enabled = true, tags = false }: UseMentionAutocompleteOptions): MentionAutocomplete {
  const api = useApi();
  const blocks = useBlocks();
  const uid = useId();
  const listId = `${uid}-mentions`;
  const mentionHintId = `${uid}-mention-hint`;
  const tagHintId = `${uid}-tag-hint`;

  const [ctx, setCtx] = useState<Trigger | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [results, setResults] = useState<Results | null>(null);
  const [unsupported, setUnsupported] = useState(() => unsupportedClients.has(api));
  const [tagUnsupported, setTagUnsupported] = useState(() => tagUnsupportedClients.has(api));
  const [activeFor, setActiveFor] = useState<{ key: string; index: number }>({ key: "", index: 0 });

  const composing = useRef(false);
  const cache = useRef(new Map<string, MentionSuggestion[]>());
  const tagCache = useRef(new Map<string, TagCount[]>());
  const seq = useRef(0);
  const inflight = useRef<AbortController | null>(null);
  const pendingCaret = useRef<{ text: string; caret: number } | null>(null);

  /** Re-reads the caret: the trigger holds only for a focused textarea with a collapsed caret and no composition. */
  const evaluate = useCallback(() => {
    const el = textareaRef.current;
    let next: Trigger | null = null;
    if (el && !composing.current && el.ownerDocument.activeElement === el && el.selectionStart === el.selectionEnd) {
      const caret = el.selectionStart ?? 0;
      const m = mentionQueryAt(el.value, caret);
      if (m) next = { kind: "mention", ...m };
      else if (tags) {
        const h = hashtagQueryAt(el.value, caret);
        if (h) next = { kind: "tag", ...h };
      }
    }
    const key = keyOf(next);
    setCtx((prev) => (keyOf(prev) === key ? prev : next));
    // An Escape (or an insert) keeps the list closed until the query text changes.
    setDismissed((d) => (d !== null && d !== key ? null : d));
  }, [textareaRef, tags]);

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

  const kind: TriggerKind | null = ctx ? ctx.kind : null;
  const kindOn = kind === "mention" ? !unsupported : kind === "tag" ? tags && !tagUnsupported : false;
  const query = enabled && kindOn && ctx && !isDismissed ? ctx.query : null;
  const queryLower = query === null ? null : query.toLowerCase();

  useEffect(() => {
    // Any newer query (or none) makes older responses stale.
    const mine = ++seq.current;
    inflight.current?.abort();
    inflight.current = null;
    if (queryLower === null || query === null || kind === null) {
      setResults(null);
      return;
    }
    if (kind === "tag") {
      const cachedTags = tagCache.current.get(queryLower);
      if (cachedTags) {
        setResults({ kind, query: queryLower, items: cachedTags });
        return;
      }
    } else {
      const cached = cache.current.get(queryLower);
      if (cached) {
        setResults({ kind, query: queryLower, items: cached });
        return;
      }
    }
    const fail = (e: unknown) => {
      if (mine !== seq.current) return;
      inflight.current = null;
      if (isApiError(e) && e.status === 404) {
        if (kind === "tag") {
          tagUnsupportedClients.add(api);
          setTagUnsupported(true);
        } else {
          unsupportedClients.add(api);
          setUnsupported(true);
        }
      }
      setResults(null);
    };
    const timer = setTimeout(() => {
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      inflight.current = ctrl;
      if (kind === "tag") {
        api.tagSuggestions(query, ctrl?.signal).then((r) => {
          if (mine !== seq.current) return;
          inflight.current = null;
          const items: TagCount[] = [];
          for (const x of r && Array.isArray(r.items) ? r.items : [])
            if (isValidTagSuggestion(x) && !items.some((t) => t.tag === x.tag)) items.push(x);
          const top = items.slice(0, TAG_SUGGEST_LIMIT);
          tagCache.current.set(queryLower, top);
          setResults({ kind: "tag", query: queryLower, items: top });
        }, fail);
        return;
      }
      api.mentionSuggestions(query, ctrl?.signal).then((r) => {
        if (mine !== seq.current) return;
        inflight.current = null;
        const items = r && Array.isArray(r.items) ? r.items.filter(isValidMentionSuggestion).slice(0, MENTION_SUGGEST_LIMIT) : [];
        cache.current.set(queryLower, items);
        setResults({ kind: "mention", query: queryLower, items });
      }, fail);
    }, MENTION_SUGGEST_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `query` only differs from `queryLower` in case; the request uses the latest typed form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, kind, queryLower]);

  // Abort on unmount.
  useEffect(
    () => () => {
      seq.current++;
      inflight.current?.abort();
    },
    [],
  );

  const mentionItems = useMemo(
    () => (results && results.kind === "mention" ? results.items.filter((s) => !blocks.isBlocked(s.user.id)) : []),
    [results, blocks],
  );
  const tagItems = results && results.kind === "tag" ? results.items : [];
  // Results of the other trigger kind (still showing while the new kind loads) never open the list.
  const shownKind = results && results.kind === kind ? kind : null;
  const count = shownKind === "tag" ? tagItems.length : shownKind === "mention" ? mentionItems.length : 0;
  const open = query !== null && count > 0;
  const listKey = !open
    ? ""
    : shownKind === "tag"
      ? `tag|${results!.query}|${tagItems.map((t) => t.tag).join(",")}`
      : `mention|${results!.query}|${mentionItems.map((s) => s.user.id).join(",")}`;
  const active = open && activeFor.key === listKey ? Math.min(activeFor.index, count - 1) : 0;
  const optionId = (i: number) => `${listId}-opt-${i}`;

  const close = () => {
    if (ctx) setDismissed(ctxKey);
  };

  const insertText = (r: { text: string; caret: number }, inserted: Trigger) => {
    pendingCaret.current = r;
    // The inserted name itself would match again when no space was added: keep the list closed for it.
    setDismissed(keyOf(inserted));
    onChange(r.text);
  };

  const insertMention = (s: MentionSuggestion) => {
    const el = textareaRef.current;
    if (!el || !ctx) return;
    const end = ctx.start + 1 + ctx.query.length;
    insertText(applyMention(el.value, ctx.start, end, s.user.username), { kind: "mention", start: ctx.start, query: s.user.username });
  };

  const insertTag = (t: TagCount) => {
    const el = textareaRef.current;
    if (!el || !ctx) return;
    const end = ctx.start + 1 + ctx.query.length;
    const tag = t.tag.toLowerCase();
    insertText(applyHashtag(el.value, ctx.start, end, tag), { kind: "tag", start: ctx.start, query: tag });
  };

  const insertActive = () => {
    if (shownKind === "tag") insertTag(tagItems[active]);
    else insertMention(mentionItems[active]);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
        e.preventDefault();
        const n = count;
        const next = e.key === "ArrowDown" ? (active + 1) % n : (active - 1 + n) % n;
        setActiveFor({ key: listKey, index: next });
        return true;
      }
      case "Enter":
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
        e.preventDefault();
        insertActive();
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

  const keepFocus = {
    onPointerDown: (e: { preventDefault: () => void }) => e.preventDefault(),
    onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault(),
  };

  const list = (
    <>
      {open && shownKind === "mention" && (
        <ul id={listId} className="pf-mention-list" role="listbox" aria-label={MENTION_LIST_LABEL}>
          {mentionItems.map((s, i) => (
            <li
              key={s.user.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              className="pf-mention-list__option"
              {...keepFocus}
              onClick={() => insertMention(s)}
            >
              <Avatar user={s.user} size={24} />
              <span className="pf-mention-list__name">{s.user.displayName || s.user.username}</span>
              <span className="pf-mention-list__handle">@{s.user.username}</span>
              {s.following === true && <span className="pf-badge pf-mention-list__badge">{MENTION_FOLLOWING_TEXT}</span>}
            </li>
          ))}
        </ul>
      )}
      {open && shownKind === "tag" && (
        <ul id={listId} className="pf-mention-list" role="listbox" aria-label={TAG_LIST_LABEL}>
          {tagItems.map((t, i) => (
            <li
              key={t.tag}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              className="pf-mention-list__option pf-mention-list__option--tag"
              {...keepFocus}
              onClick={() => insertTag(t)}
            >
              <span className="pf-mention-list__name">#{t.tag}</span>
              <span className="pf-mention-list__handle">{tagSuggestionCountText(t.count)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="pf-sr-only" aria-live="polite" aria-atomic="true">
        {open ? (shownKind === "tag" ? tagsFoundText(count) : mentionsFoundText(count)) : ""}
      </div>
    </>
  );

  const showMentionHint = distinctMentionCount(value) > MENTIONS_MAX;
  const showTagHint = tags && distinctHashtagCount(value) > HASHTAGS_MAX;
  const hint =
    showMentionHint || showTagHint ? (
      <>
        {showMentionHint && (
          <p id={mentionHintId} className="pf-mention-hint pf-small">
            {MENTION_CAP_HINT}
          </p>
        )}
        {showTagHint && (
          <p id={tagHintId} className="pf-mention-hint pf-small">
            {TAG_CAP_HINT}
          </p>
        )}
      </>
    ) : null;
  const hintIds = [showMentionHint ? mentionHintId : null, showTagHint ? tagHintId : null].filter((x): x is string => x !== null);

  return { textareaProps, handleKeyDown, list, hint, hintId: hintIds.length ? hintIds.join(" ") : null, open };
}

/** Joins `aria-describedby` ids, skipping empty ones. */
export function describedBy(...ids: (string | null | undefined | false)[]): string | undefined {
  const out = ids.filter((x): x is string => typeof x === "string" && x.length > 0);
  return out.length ? out.join(" ") : undefined;
}
