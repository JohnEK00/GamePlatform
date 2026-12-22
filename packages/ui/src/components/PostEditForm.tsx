// F053 (spec section 0.11): the inline editor of a post (text and image descriptions) or a post reply (text).
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from "react";
import type { EditPostRequest, Post, PostImage, PostReply } from "../api/types";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import {
  changedAlts,
  EDIT_IMAGES_NOTE,
  isValidPost,
  isValidPostReply,
  normalizePostBody,
  POST_BODY_MAX,
  POST_LINES_MESSAGE,
  POST_UPDATED_TOAST,
  postEditChanged,
  postImagesOf,
  postLength,
  REPLY_LINES_MESSAGE,
  REPLY_UPDATED_TOAST,
  validatePostBody,
} from "../posts";
import { errorMessage } from "../util";
import { AltTextDialog } from "./AltTextDialog";
import { Alert, Spinner } from "./common";
import { describedBy as joinIds, useMentionAutocomplete } from "./MentionAutocomplete";

const DOT = String.fromCodePoint(0xb7);

type CommonProps = {
  /** Cancel, Escape, or Save with nothing changed: the parent closes the editor (and returns focus to Edit). */
  onCancel: () => void;
  /** The form's id (the Edit button's `aria-controls`). */
  id?: string;
  /** The textarea. */
  textareaRef?: Ref<HTMLTextAreaElement>;
};

export type PostEditFormProps =
  | (CommonProps & {
      kind: "post";
      item: Post;
      /** Called with the saved post (the server's response), before the toast. The parent closes the editor. */
      onSaved: (post: Post) => void;
    })
  | (CommonProps & {
      kind: "reply";
      item: PostReply;
      /** Called with the saved reply (the server's response), before the toast. The parent closes the editor. */
      onSaved: (reply: PostReply) => void;
    });

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

/**
 * `form.pf-post-edit`: the text (with F046 mention suggestions), for posts the descriptions of the images (F038
 * `AltTextDialog`; nothing is sent until Save), the Alert, the counter, Cancel and Save. It owns the request
 * (`baseEditedAt` = the `editedAt` it was opened with) and the success toast. Focus starts in the textarea with the
 * caret at the end.
 */
export function PostEditForm(props: PostEditFormProps) {
  const { kind, item, onCancel, id, textareaRef } = props;
  const api = useApi();
  const toast = useToast();
  const uid = useId();
  const isPost = kind === "post";
  const images: PostImage[] = isPost ? postImagesOf(item as Post) : [];
  const hasAttachment = isPost && !!(item as Post).attachment;

  const [text, setText] = useState(() => item.body ?? "");
  const [alts, setAlts] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const img of images) out[img.id] = img.alt ?? "";
    return out;
  });
  const [altFor, setAltFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const alive = useRef(true);

  const n = postLength(text);
  const over = n > POST_BODY_MAX;
  const emptyOk = isPost && images.length > 0;
  const blocked = over || (n === 0 && !emptyOk);
  const textId = `${uid}-text`;
  const countId = `${uid}-count`;
  const noteId = `${uid}-note`;
  const showNote = isPost && (images.length > 0 || hasAttachment);

  // Spec section 0.13: focus in the textarea with the caret at the end.
  useLayoutEffect(() => {
    alive.current = true;
    const el = inputRef.current;
    if (el) {
      el.focus();
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // Some environments don't support selection on this element; focus is enough.
      }
    }
    return () => {
      alive.current = false;
    };
  }, []);

  const changeText = (value: string) => {
    setText(value);
    if (error) setError(null);
  };

  const mention = useMentionAutocomplete({ textareaRef: inputRef, value: text, onChange: changeText, tags: true });

  const cancel = () => {
    if (busyRef.current) return;
    onCancel();
  };

  const submit = async () => {
    if (busyRef.current || blocked) return;
    const problem = validatePostBody(text, isPost ? POST_LINES_MESSAGE : REPLY_LINES_MESSAGE);
    if (problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    const stored = { body: item.body, images };
    if (!postEditChanged(stored, text, isPost ? alts : null)) {
      onCancel();
      return;
    }
    const body = normalizePostBody(text);
    const baseEditedAt = typeof item.editedAt === "string" && item.editedAt ? item.editedAt : null;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (props.kind === "post") {
        const changed = changedAlts(stored, alts);
        const req: EditPostRequest = changed.length > 0 ? { body, images: changed, baseEditedAt } : { body, baseEditedAt };
        const res = await api.editPost(props.item.id, req);
        const saved: Post = isValidPost(res)
          ? res
          : {
              ...props.item,
              body,
              images: images.map((img) => ({ ...img, alt: (alts[img.id] ?? img.alt).trim() })),
              editedAt: new Date().toISOString(),
            };
        busyRef.current = false;
        if (!alive.current) return;
        setBusy(false);
        props.onSaved(saved);
      } else {
        const res = await api.editPostReply(props.item.id, { body, baseEditedAt });
        const saved: PostReply = isValidPostReply(res) ? res : { ...props.item, body, editedAt: new Date().toISOString() };
        busyRef.current = false;
        if (!alive.current) return;
        setBusy(false);
        props.onSaved(saved);
      }
      toast.success(isPost ? POST_UPDATED_TOAST : REPLY_UPDATED_TOAST);
    } catch (err) {
      busyRef.current = false;
      if (!alive.current) return;
      setBusy(false);
      // Spec section 0.11: the server's sentence; the text is kept and focus stays where it is (on Save).
      setError(errorMessage(err));
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // F046: an open mention list takes Escape (and Enter) first.
    if (mention.handleKeyDown(e)) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      cancel();
    }
  };

  const altImage = altFor ? images.find((img) => img.id === altFor) : undefined;
  const altIndex = altImage ? images.indexOf(altImage) + 1 : 0;

  const form = (
    <form id={id} className="pf-post-edit" aria-label={isPost ? "Edit post" : "Edit reply"} onSubmit={onSubmit} noValidate>
      <label className="pf-sr-only" htmlFor={textId}>
        {isPost ? "Post text" : "Reply text"}
      </label>
      <div className="pf-mention-field">
        <textarea
          id={textId}
          ref={(el) => {
            inputRef.current = el;
            assignRef(textareaRef, el);
          }}
          className="pf-input pf-post-edit__input"
          rows={isPost ? 3 : 2}
          value={text}
          {...mention.textareaProps}
          aria-describedby={joinIds(countId, showNote ? noteId : null, mention.hintId)}
          onChange={(e) => changeText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {mention.list}
      </div>
      {mention.hint}
      {images.length > 0 && (
        <ul className="pf-post-edit__images" aria-label="Image descriptions">
          {images.map((img, i) => {
            const k = i + 1;
            const alt = alts[img.id] ?? "";
            return (
              <li key={img.id} className="pf-post-edit__image">
                <img className="pf-post-edit__thumb" src={api.url(img.thumbUrl)} alt="" width={48} height={48} />
                <span className="pf-post-edit__image-text">
                  <span className="pf-post-edit__image-name">Image {k}</span>
                  <span className="pf-post-edit__alt pf-muted pf-small">{alt || "No description"}</span>
                </span>
                <button
                  type="button"
                  className="pf-linkbtn pf-post-edit__describe"
                  aria-haspopup="dialog"
                  aria-label={alt ? `Edit description of image ${k}` : `Add description to image ${k}`}
                  onClick={() => setAltFor(img.id)}
                >
                  {alt ? "Edit description" : "Add description"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {showNote && (
        <p className="pf-post-edit__note pf-muted pf-small" id={noteId}>
          {EDIT_IMAGES_NOTE}
        </p>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="pf-post-edit__foot">
        <span className={`pf-post-composer__count pf-post-edit__count${over ? " is-over" : ""}`} id={countId}>
          {over ? `${n} / ${POST_BODY_MAX} ${DOT} ${n - POST_BODY_MAX} too many` : `${n} / ${POST_BODY_MAX}`}
        </span>
        <span className="pf-post-edit__buttons">
          <button type="button" className="pf-btn pf-btn--ghost pf-btn--sm" aria-disabled={busy || undefined} onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="pf-btn pf-btn--primary pf-btn--sm" disabled={blocked} aria-disabled={busy || undefined} aria-busy={busy || undefined}>
            {busy ? <Spinner size={14} decorative /> : null} Save
          </button>
        </span>
      </div>
    </form>
  );

  // The dialog sits outside the form: no nested forms, and Enter in its field never submits the edit.
  return (
    <>
      {form}
      {altImage && (
        <AltTextDialog
          index={altIndex}
          previewUrl={api.url(altImage.thumbUrl)}
          initialAlt={alts[altImage.id] ?? ""}
          onSave={(alt) => setAlts((m) => ({ ...m, [altImage.id]: alt }))}
          onClose={() => setAltFor(null)}
        />
      )}
    </>
  );
}
