import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { isApiError } from "../api/client";
import type { ReportReason, ReportTargetType } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { useToast } from "../context/toast";
import { errorMessage } from "../util";
import { Alert, Spinner } from "./common";
import { useModal } from "./useModal";

export const REPORT_REASONS: { value: ReportReason; label: string; hint: string }[] = [
  { value: "spam", label: "Spam", hint: "Ads, scams or repeated junk" },
  { value: "offensive", label: "Offensive", hint: "Hateful, harassing or explicit content" },
  { value: "broken", label: "Broken", hint: "Doesn't load or is unplayable" },
  { value: "copyright", label: "Copyright", hint: "Uses someone else's work without permission" },
  { value: "other", label: "Other", hint: "Something else — tell us below" },
];

/** UI-POLISH-2 section 4.1: the field-level error when "Other" is chosen without details. */
export const REPORT_DETAILS_REQUIRED = "Describe the problem in Details.";

export type ReportDialogProps = {
  open: boolean;
  targetType: ReportTargetType;
  targetId: string;
  /** e.g. the game title, shown in the heading */
  targetLabel?: string;
  /** The item author's display name; the heading reads `Report {what} by {targetAuthor}`. */
  targetAuthor?: string;
  onClose: () => void;
};

/** Modal form: reason + optional details → POST /api/reports. */
export function ReportDialog({ open, targetType, targetId, targetLabel, targetAuthor, onClose }: ReportDialogProps) {
  const api = useApi();
  const toast = useToast();
  const [reason, setReason] = useState<ReportReason>("spam");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const detailsRef = useRef<HTMLTextAreaElement>(null);
  const ref = useModal<HTMLFormElement>(open, onClose, { initialFocus: "input[type=radio]:checked", canClose: !busy });
  const uid = useId();

  useEffect(() => {
    if (!open) return;
    setReason("spam");
    setDetails("");
    setError(null);
    setDetailsError(null);
  }, [open]);

  if (!open) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // The submit uses aria-disabled (keeps focus while sending), so a second submit is ignored here.
    if (busy) return;
    if (reason === "other" && !details.trim()) {
      flushSync(() => setDetailsError(REPORT_DETAILS_REQUIRED));
      detailsRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.createReport({ targetType, targetId, reason, details: details.trim() || undefined });
      toast.success("Report sent", "Thanks — a moderator will take a look.");
      onClose();
    } catch (err) {
      if (isApiError(err) && err.code === "conflict") {
        toast.info("Already reported", "You already have an open report on this.");
        onClose();
      } else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const what =
    targetType === "game"
      ? "game"
      : targetType === "screenshot"
        ? "screenshot"
        : targetType === "collection"
          ? "collection"
          : targetType === "user"
            ? "profile"
            : targetType === "post"
              ? "post"
              : targetType === "postReply"
                ? "reply"
                : "comment";
  return (
    <div className="pf-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="pf-modal pf-report" role="dialog" aria-modal="true" aria-labelledby={`${uid}-title`} ref={ref} onSubmit={submit}>
        <h2 id={`${uid}-title`}>
          Report {what}
          {targetAuthor ? ` by ${targetAuthor}` : null}
          {targetLabel ? <span className="pf-muted">: {targetLabel}</span> : null}
        </h2>
        <fieldset className="pf-report__reasons">
          <legend className="pf-label">Reason</legend>
          {REPORT_REASONS.map((r) => (
            <label key={r.value} className={`pf-report__reason${reason === r.value ? " is-active" : ""}`}>
              <input type="radio" name={`${uid}-reason`} value={r.value} checked={reason === r.value}
                onChange={() => {
                  setReason(r.value);
                  setDetailsError(null);
                }}
              />
              <span>
                <strong>{r.label}</strong>
                <span className="pf-muted pf-small">{r.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="pf-field">
          <label className="pf-label" htmlFor={`${uid}-details`}>
            Details {reason === "other" ? <span className="pf-req">*</span> : <span className="pf-muted pf-small">(optional)</span>}
          </label>
          <textarea
            ref={detailsRef}
            id={`${uid}-details`}
            className="pf-input"
            rows={3}
            maxLength={1000}
            value={details}
            onChange={(e) => {
              setDetails(e.target.value);
              setDetailsError(null);
            }}
            aria-invalid={detailsError ? "true" : undefined}
            aria-describedby={detailsError ? `${uid}-count ${uid}-details-error` : `${uid}-count`}
            placeholder="Anything that helps a moderator understand the problem"
          />
          <span className="pf-field__hint" id={`${uid}-count`}>
            {details.length}/1000
          </span>
          {detailsError && (
            <p className="pf-field__error" id={`${uid}-details-error`}>
              {detailsError}
            </p>
          )}
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="pf-modal__actions">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={() => !busy && onClose()} aria-disabled={busy || undefined}>
            Cancel
          </button>
          {/* Review 17 D4 (audit L8): sending a report is the dialog's main action, not a destructive one. */}
          <button type="submit" className="pf-btn pf-btn--primary" aria-disabled={busy || undefined} aria-busy={busy || undefined}>
            {busy ? <Spinner size={14} decorative /> : null} Send report
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * F056 section 0.7: `prompt(open)` calls `open` when signed in; signed out it shows the `Log in to report content`
 * toast (with a `Log in` action back to this page) instead.
 */
export function useReportPrompt(): (open: () => void) => void {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  return (open: () => void) => {
    if (!user) {
      toast.show({
        kind: "info",
        title: "Log in to report content",
        action: { label: "Log in", onClick: () => navigate(`/login?next=${encodeURIComponent(location.pathname)}`) },
      });
      return;
    }
    open();
  };
}

/** "Report" link-button that opens the ReportDialog (prompts to log in when anonymous). */
export function ReportButton({
  targetType,
  targetId,
  targetLabel,
  targetAuthor,
  className = "pf-linkbtn",
  children = "Report",
  ariaLabel,
}: {
  targetType: ReportTargetType;
  targetId: string;
  targetLabel?: string;
  /** UI-POLISH-2 section 4.2: the item author's display name, for the dialog heading. */
  targetAuthor?: string;
  className?: string;
  children?: ReactNode;
  /** F031: the button's accessible name (e.g. "Report post by Mia"); absent = no aria-label. */
  ariaLabel?: string;
}) {
  const prompt = useReportPrompt();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => prompt(() => setOpen(true))}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
      >
        {children}
      </button>
      <ReportDialog open={open} targetType={targetType} targetId={targetId} targetLabel={targetLabel} targetAuthor={targetAuthor} onClose={() => setOpen(false)} />
    </>
  );
}
