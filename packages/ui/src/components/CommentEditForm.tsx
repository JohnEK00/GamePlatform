// F057 section 0.20: the inline editor of a comment or comment reply, built on CommentForm. ASCII-only source.
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { COMMENT_UPDATED_TOAST, normalizeComment, type RawComment } from "../api/comments";
import type { Comment } from "../api/types";
import { useApi } from "../context/config";
import { useToast } from "../context/toast";
import { errorMessage } from "../util";
import { CommentForm } from "./CommentForm";

export type CommentEditFormProps = {
  comment: Comment;
  /** Called with the saved comment (the server's, normalised) before the `Comment updated` toast. */
  onSaved: (c: Comment) => void;
  /** Cancel, Escape, or a Save that changes nothing. Ignored while a save is in flight. */
  onCancel: () => void;
  /** The textarea element (for callers that manage focus). */
  textareaRef?: Ref<HTMLTextAreaElement>;
};

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

/** A response is a usable comment: an object with this comment's id, a string body and createdAt, and an author. */
function isUsableComment(x: unknown, id: string): x is RawComment {
  if (!x || typeof x !== "object") return false;
  const c = x as Record<string, unknown>;
  return c.id === id && typeof c.body === "string" && typeof c.createdAt === "string" && !!c.author && typeof c.author === "object";
}

/**
 * Edits the text of `comment` (PATCH /api/comments/{id} with `baseEditedAt`). The same form as a reply (counter,
 * Ctrl/Cmd+Enter, Escape after the mention list, Cancel, mention autocomplete), labelled `Edit comment`, with `Save`.
 * Saving the stored text closes without a request. Errors show the server's sentence in the form's alert, keep the
 * text, and put focus back in the textarea.
 */
export function CommentEditForm({ comment, onSaved, onCancel, textareaRef }: CommentEditFormProps) {
  const api = useApi();
  const toast = useToast();
  const [text, setText] = useState(comment.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const wrapRef = useRef<HTMLDivElement>(null);

  const textarea = () => wrapRef.current?.querySelector<HTMLTextAreaElement>("textarea") ?? null;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!textareaRef) return;
    assignRef(textareaRef, textarea());
    return () => assignRef(textareaRef, null);
  }, [textareaRef]);

  const change = (value: string) => {
    setText(value);
    if (error) setError(null);
  };

  const cancel = () => {
    if (busyRef.current) return;
    onCancel();
  };

  const submit = async (body: string) => {
    if (busyRef.current) return;
    if (body === comment.body) {
      onCancel();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res: unknown = await api.editComment(comment.id, { body, baseEditedAt: comment.editedAt ?? null });
      const saved: Comment = isUsableComment(res, comment.id)
        ? normalizeComment(res)
        : { ...comment, body, editedAt: new Date().toISOString() };
      busyRef.current = false;
      if (!alive.current) return;
      setBusy(false);
      onSaved(saved);
      toast.success(COMMENT_UPDATED_TOAST);
    } catch (err) {
      busyRef.current = false;
      if (!alive.current) return;
      setBusy(false);
      setError(errorMessage(err));
      // Save was disabled while busy, so focus can't stay there: back to the text (the alert is read anyway).
      textarea()?.focus();
    }
  };

  return (
    <div ref={wrapRef} className="pf-comment-edit-wrap">
      <CommentForm
        inputId={`comment-edit-${comment.id}`}
        formId={`comment-edit-form-${comment.id}`}
        formLabel="Edit comment"
        label="Comment text"
        submitLabel="Save"
        value={text}
        onChange={change}
        onSubmit={submit}
        busy={busy}
        error={error}
        onCancel={cancel}
        autoFocus
        className="pf-comment-edit"
        shortcutAction="save"
      />
    </div>
  );
}
