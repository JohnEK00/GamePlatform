import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { commentPermalink } from "../api/comments";
import { useResolveUrl } from "../context/config";
import type { Report, ReportAction, ReportStatus } from "../api/types";
import { useApi } from "../context/config";
import { useAuth } from "../context/auth";
import { useToast } from "../context/toast";
import { ConfirmDialog, EmptyState, ErrorState, Pagination, Skeleton, UserLink } from "../components/common";
import { PageHeader } from "../components/PageHeader";
import { HOME_PICKS_PATH, HOME_PICKS_TITLE } from "../homePicks";
import { REPORT_REASONS } from "../components/Report";
import { postPath, postReplyPath } from "../posts";
import { TabPanel, Tabs } from "../components/Tabs";
import { errorMessage, formatDate, timeAgo, useAsync, useDocumentTitle } from "../util";

const PER_PAGE = 25;
const STATUS_TABS_ID = "pf-admin-status";

const ACTION_COPY: Record<ReportAction, { label: string; title: (r: Report) => string; body: (r: Report) => string; danger: boolean }> = {
  dismiss: {
    label: "Dismiss",
    title: () => "Dismiss this report?",
    body: () => "The content stays up. All open reports on the same target are resolved as dismissed.",
    danger: false,
  },
  unpublish: {
    label: "Unpublish",
    title: (r) => `Unpublish “${r.targetPreview}”?`,
    body: () => "The game is hidden from everyone but its owner, who can fix and republish it.",
    danger: true,
  },
  delete: {
    label: "Delete",
    title: (r) =>
      r.targetType === "game"
        ? `Delete “${r.targetPreview}”?`
        : r.targetType === "screenshot"
          ? "Delete this screenshot?"
          : r.targetType === "collection"
            ? "Delete this collection?"
            : r.targetType === "post"
              ? "Delete this post?"
              : r.targetType === "postReply"
                ? "Delete this reply?"
                : "Delete this comment?",
    body: (r) =>
      r.targetType === "game"
        ? "The game, its files, ratings, comments and scores are removed permanently."
        : r.targetType === "screenshot"
          ? "The screenshot and its files are removed permanently."
          : r.targetType === "collection"
            ? "The games stay on the site; only this list is removed."
            : r.targetType === "post"
              ? "The post is removed permanently."
              : r.targetType === "postReply"
                ? "The reply is removed permanently."
                : "The comment is removed permanently, together with any replies to it.",
    danger: true,
  },
  clearProfile: {
    label: "Clear profile",
    title: (r) => `Clear ${r.targetPreview}'s profile?`,
    body: () => "Their display name, bio, links, avatar and banner are reset. Their games, comments and other content stay up.",
    danger: true,
  },
};

const KNOWN_TARGET_TYPES: ReadonlySet<string> = new Set(["game", "comment", "screenshot", "collection", "user", "post", "postReply"]);

/** "@mia" → "mia" (a user report's preview); null when it isn't a username preview. */
function previewUsername(preview: string): string | null {
  const m = /^@([^\s/?#]+)$/.exec((preview ?? "").trim());
  return m ? m[1] : null;
}

/** Moderation actions per target type; unknown (newer) types get Dismiss only. */
export function reportActions(targetType: string): ReportAction[] {
  if (targetType === "game") return ["dismiss", "unpublish", "delete"];
  if (targetType === "user") return ["dismiss", "clearProfile"];
  if (KNOWN_TARGET_TYPES.has(targetType)) return ["dismiss", "delete"];
  return ["dismiss"];
}

function gameLink(gameId: string | null | undefined): string | null {
  return gameId ? `/games/${encodeURIComponent(gameId)}` : null;
}

/** F053 section 0.9 (F057: comments too): a report quotes the whole reported text when the server kept it. */
function reportedText(r: Report): string {
  return typeof r.targetText === "string" && r.targetText ? r.targetText : r.targetPreview;
}

/** F053 section 0.9: the target was edited after the report was made. */
function editedAfterReport(r: Report): boolean {
  if (typeof r.targetEditedAt !== "string" || !r.targetEditedAt) return false;
  const edited = Date.parse(r.targetEditedAt);
  const reported = Date.parse(r.createdAt);
  return !Number.isNaN(edited) && !Number.isNaN(reported) && edited > reported;
}

/** The note after the quote of an edited post or reply (`View post` / `View in context` is the link's text). */
function EditedAfterReport({ report, linkText }: { report: Report; linkText: string }) {
  if (!editedAfterReport(report)) return null;
  return (
    <p className="pf-report-row__edited pf-small pf-muted">
      Edited after it was reported. The quote is the reported text; {linkText} shows the current one.
    </p>
  );
}

function reasonLabel(r: Report["reason"]): string {
  return REPORT_REASONS.find((x) => x.value === r)?.label ?? r;
}

function ReportRow({ report, onResolved }: { report: Report; onResolved: (r: Report) => void }) {
  const api = useApi();
  const toast = useToast();
  const [confirm, setConfirm] = useState<ReportAction | null>(null);
  const [busy, setBusy] = useState(false);
  const resolveUrl = useResolveUrl();
  // Unpublish only makes sense for games; comments, (F005) screenshots and (F008) collections get Dismiss / Delete.
  const actions = reportActions(report.targetType);
  const gamePath = gameLink(report.targetGameId);

  const run = async (action: ReportAction) => {
    setBusy(true);
    try {
      const r = await api.resolveReport(report.id, action);
      toast.success(`Report resolved: ${action}`, report.targetPreview.slice(0, 80));
      setConfirm(null);
      onResolved(r);
    } catch (e) {
      toast.error("Couldn't resolve report", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = confirm ? ACTION_COPY[confirm] : null;
  return (
    <li className="pf-report-row">
      <div className="pf-report-row__head">
        <span className={`pf-badge pf-badge--${report.targetType}`}>{report.targetType}</span>
        <span className={`pf-badge pf-badge--reason pf-badge--reason-${report.reason}`}>{reasonLabel(report.reason)}</span>
        <time className="pf-muted pf-small" dateTime={report.createdAt} title={formatDate(report.createdAt)}>
          {timeAgo(report.createdAt)}
        </time>
        <span className="pf-muted pf-small pf-report-row__by">
          by <UserLink user={report.reporter} size={18} />
        </span>
      </div>
      <div className="pf-report-row__target">
        {report.targetType === "game" ? (
          gamePath ? (
            <Link to={gamePath} className="pf-report-row__title">
              {report.targetPreview}
            </Link>
          ) : (
            <strong className="pf-report-row__title">{report.targetPreview}</strong>
          )
        ) : report.targetType === "collection" ? (
          <>
            <strong className="pf-report-row__title pf-report-row__title--text">{report.targetPreview}</strong>{" "}
            <Link to={`/c/${encodeURIComponent(report.targetId)}`} className="pf-small">
              View collection →
            </Link>
          </>
        ) : report.targetType === "user" ? (
          <>
            <strong className="pf-report-row__title pf-report-row__title--text">{report.targetPreview}</strong>{" "}
            {previewUsername(report.targetPreview) && (
              <Link to={`/u/${encodeURIComponent(previewUsername(report.targetPreview)!)}`} className="pf-small">
                View profile →
              </Link>
            )}
          </>
        ) : report.targetType === "screenshot" ? (
          <div className="pf-report-row__shot">
            {report.targetImageUrl ? (
              <a href={resolveUrl(report.targetImageFullUrl ?? report.targetImageUrl) ?? undefined} target="_blank" rel="noopener" className="pf-report-row__thumb" title="Open full size">
                <img src={resolveUrl(report.targetImageUrl) ?? undefined} alt={`Reported screenshot: ${report.targetPreview}`} width={120} />
              </a>
            ) : (
              <span className="pf-report-row__thumb pf-report-row__thumb--gone pf-muted pf-small">(deleted)</span>
            )}
            <div>
              <blockquote className="pf-report-row__quote">{report.targetPreview}</blockquote>
              {gamePath && (
                <Link to={gamePath} className="pf-small">
                  View the game →
                </Link>
              )}
            </div>
          </div>
        ) : report.targetType === "post" ? (
          report.targetImageUrl ? (
            // F038 § 0.15: the post's first image, as on screenshot rows, before the quote.
            <div className="pf-report-row__shot">
              <a href={resolveUrl(report.targetImageFullUrl ?? report.targetImageUrl) ?? undefined} target="_blank" rel="noopener" className="pf-report-row__thumb" title="Open full size">
                <img src={resolveUrl(report.targetImageUrl) ?? undefined} alt="Reported post image" width={120} />
              </a>
              <div>
                <blockquote className="pf-report-row__quote">{reportedText(report)}</blockquote>
                <EditedAfterReport report={report} linkText="View post" />
                <Link to={postPath(report.targetId)} className="pf-small">
                  View post →
                </Link>
              </div>
            </div>
          ) : (
            <>
              <blockquote className="pf-report-row__quote">{reportedText(report)}</blockquote>
              <EditedAfterReport report={report} linkText="View post" />
              <Link to={postPath(report.targetId)} className="pf-small">
                View post →
              </Link>
            </>
          )
        ) : report.targetType === "postReply" ? (
          <>
            <blockquote className="pf-report-row__quote">{reportedText(report)}</blockquote>
            <EditedAfterReport report={report} linkText="View in context" />
            {/* F031: the permalink opens the post with the reply highlighted and focused. */}
            {typeof report.targetPostId === "string" && report.targetPostId && (
              <Link to={postReplyPath(report.targetPostId, report.targetId)} className="pf-small">
                View in context →
              </Link>
            )}
          </>
        ) : report.targetType === "comment" ? (
          <>
            {/* F057 section 0.19: the reported text (targetText, else the preview) and the edited-after note. */}
            <blockquote className="pf-report-row__quote">{reportedText(report)}</blockquote>
            <EditedAfterReport report={report} linkText="View in context" />
            {/* F006: the permalink opens the game page with the comment (or reply) highlighted and focused. */}
            {report.targetGameId && (
              <Link to={commentPermalink(report.targetGameId, report.targetId)} className="pf-small">
                View in context →
              </Link>
            )}
          </>
        ) : (
          <blockquote className="pf-report-row__quote">{report.targetPreview}</blockquote>
        )}
      </div>
      {report.details && <p className="pf-report-row__details">“{report.details}”</p>}
      {report.status === "open" ? (
        <div className="pf-report-row__actions">
          {actions.map((a) => (
            <button
              key={a}
              type="button"
              className={`pf-btn pf-btn--sm ${ACTION_COPY[a].danger ? "pf-btn--danger" : "pf-btn--ghost"}`}
              onClick={() => setConfirm(a)}
              disabled={busy}
            >
              {ACTION_COPY[a].label}
            </button>
          ))}
        </div>
      ) : (
        <p className="pf-muted pf-small">
          Resolved{report.resolution ? ` · ${report.resolution}` : ""}
          {report.resolvedAt ? ` · ${formatDate(report.resolvedAt)}` : ""}
        </p>
      )}
      <ConfirmDialog
        open={!!confirm}
        title={copy && confirm ? copy.title(report) : ""}
        confirmLabel={copy?.label ?? "Confirm"}
        danger={copy?.danger}
        busy={busy}
        onConfirm={() => confirm && void run(confirm)}
        onCancel={() => setConfirm(null)}
      >
        {copy?.body(report)}
      </ConfirmDialog>
    </li>
  );
}

/** Moderation queue (role admin). */
export function AdminPage() {
  const api = useApi();
  const { user } = useAuth();
  useDocumentTitle("Moderation");
  const [params, setParams] = useSearchParams();
  const status: ReportStatus = params.get("status") === "resolved" ? "resolved" : "open";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const isAdmin = user?.role === "admin";
  const { data, loading, error, reload, setData } = useAsync(
    () => (isAdmin ? api.listReports({ status, page, perPage: PER_PAGE }) : Promise.resolve(null)),
    [api, status, page, isAdmin],
  );

  if (!isAdmin)
    return (
      <div className="pf-container pf-page">
        <EmptyState icon="🔒" title="Admins only">
          You need the admin role to see the moderation queue.
        </EmptyState>
      </div>
    );

  const setStatus = (s: ReportStatus) => setParams(s === "open" ? new URLSearchParams() : new URLSearchParams({ status: s }));

  return (
    <div className="pf-container pf-page">
      <PageHeader
        className="pf-pagehead--row"
        title="Moderation"
        description="Review reported games, comments, screenshots, collections and profiles."
        actions={
          <Link className="pf-btn pf-btn--ghost pf-btn--sm" to={HOME_PICKS_PATH}>
            {HOME_PICKS_TITLE}
          </Link>
        }
      />
      <Tabs
        id={STATUS_TABS_ID}
        label="Report status"
        value={status}
        onChange={setStatus}
        items={(["open", "resolved"] as const).map((s) => ({
          value: s,
          label: (
            <>
              {s === "open" ? "Open" : "Resolved"}
              {status === s && data ? <span className="pf-tab__count">{data.total}</span> : null}
            </>
          ),
        }))}
      />

      <TabPanel id={STATUS_TABS_ID} value={status}>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <ul className="pf-report-list">
          {[0, 1, 2].map((i) => (
            <li key={i} className="pf-report-row">
              <Skeleton height={64} />
            </li>
          ))}
        </ul>
      ) : !data || data.items.length === 0 ? (
        <EmptyState icon="✓" title={status === "open" ? "Inbox zero" : "Nothing resolved yet"}>
          {status === "open" ? "No open reports. Nice." : "Resolved reports will show up here."}
        </EmptyState>
      ) : (
        <ul className="pf-report-list">
          {data.items.map((r) => (
            <ReportRow
              key={r.id}
              report={r}
              onResolved={(res) =>
                // Resolving one report resolves every open report on the same target.
                setData((d) => {
                  if (!d) return d as never;
                  const removed = d.items.filter((x) => x.targetType === res.targetType && x.targetId === res.targetId).length;
                  return {
                    ...d,
                    items: d.items.filter((x) => !(x.targetType === res.targetType && x.targetId === res.targetId)),
                    total: Math.max(0, d.total - removed),
                  };
                })
              }
            />
          ))}
        </ul>
      )}
      {data && !error && (
        <Pagination
          page={page}
          total={data.total}
          perPage={data.perPage || PER_PAGE}
          onPage={(p) => {
            const next = new URLSearchParams(params);
            if (p === 1) next.delete("page");
            else next.set("page", String(p));
            setParams(next);
          }}
        />
      )}
      </TabPanel>
    </div>
  );
}
