import { useEffect, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate, useParams } from "react-router-dom";
import { isApiError } from "../api/client";
import type { Game } from "../api/types";
import { useApi, usePlatform } from "../context/config";
import { useToast } from "../context/toast";
import { Alert, ConfirmDialog, EmptyState, ProgressBar, Skeleton, Spinner, Thumbnail } from "../components/common";
import { PageHeader } from "../components/PageHeader";
import { PageError } from "../components/PageStates";
import { CommentSettingsForm } from "../components/CommentSettingsForm";
import { FileDrop } from "../components/FileDrop";
import { focusFirstGameFieldError, GameFields, type GameFieldValues } from "../components/GameFields";
import { ReleaseNotesField } from "../components/ReleaseNotesField";
import {
  errorMessage,
  isNotesError,
  looksLikeZip,
  parseTags,
  REPLACE_CONFLICT_MESSAGE,
  useAsync,
  useDocumentTitle,
  validateTags,
} from "../util";
import { downloadBlob } from "../studio/project";
import { BUNDLE_ACCEPT, IMAGE_ACCEPT } from "./UploadPage";

function toValues(g: Game): GameFieldValues {
  return { title: g.title, description: g.description, tags: g.tags.join(", "), published: g.published };
}

export function EditGamePage() {
  const { id = "" } = useParams();
  const api = useApi();
  const toast = useToast();
  const navigate = useNavigate();
  const platform = usePlatform();
  const { data: game, loading, error, reload, setData } = useAsync(() => api.getGame(id), [api, id]);
  useDocumentTitle(game ? `Edit ${game.title}` : "Edit game");

  const [values, setValues] = useState<GameFieldValues | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof GameFieldValues, string>>>({});
  const [thumb, setThumb] = useState<File | null>(null);
  const [bundle, setBundle] = useState<File | null>(null);
  const [progress, setProgress] = useState<{ what: string; v: number } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // F004: release notes for the next bundle, and the 409 "reload" state.
  const [notes, setNotes] = useState("");
  const [notesError, setNotesError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  // F013: "Download current bundle".
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (game && !values) setValues(toValues(game));
  }, [game, values]);

  if (error) return <PageError error={error} onRetry={reload} what="game" />;
  if (loading || !game || !values)
    return (
      <div className="pf-container pf-page pf-narrow">
        <p className="pf-sr-only" role="status">
          Loading game
        </p>
        <Skeleton width="40%" height={32} />
        <Skeleton height={360} />
      </div>
    );
  if (!game.isOwner)
    return (
      <div className="pf-container pf-page">
        <EmptyState headingLevel={1} icon="🔒" title="Not your game" action={<Link className="pf-btn" to={`/games/${game.id}`}>Back to the game</Link>}>
          Only the owner can edit this game.
        </EmptyState>
      </div>
    );

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const tags = parseTags(values.tags);
    const errs: typeof fieldErrors = {};
    if (!values.title.trim()) errs.title = "Title is required.";
    const tagErr = validateTags(tags);
    if (tagErr) errs.tags = tagErr;
    // UI-POLISH-1 section 10: the error and aria-describedby are in the DOM before focus moves.
    flushSync(() => setFieldErrors(errs));
    if (Object.keys(errs).length) {
      focusFirstGameFieldError(errs);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const g = await api.updateGame(game.id, { title: values.title.trim(), description: values.description, tags, published: values.published });
      setData(g);
      setValues(toValues(g));
      toast.success("Changes saved");
    } catch (err) {
      setSaveError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const uploadThumb = async () => {
    if (!thumb) return;
    setFileError(null);
    setProgress({ what: "Uploading thumbnail", v: 0 });
    try {
      const g = await api.replaceThumbnail(game.id, thumb, (p) => setProgress({ what: "Uploading thumbnail", v: p.fraction }));
      setData(g);
      setThumb(null);
      toast.success("Thumbnail updated");
    } catch (err) {
      setFileError(errorMessage(err));
    } finally {
      setProgress(null);
    }
  };

  const uploadBundle = async () => {
    if (!bundle) return;
    setFileError(null);
    setNotesError(null);
    setConflict(false);
    if (!(await looksLikeZip(bundle))) return setFileError(`"${bundle.name}" doesn't look like a valid .zip file.`);
    setProgress({ what: "Uploading bundle", v: 0 });
    try {
      const g = await api.replaceBundle(game.id, bundle, (p) => setProgress({ what: "Uploading bundle", v: p.fraction }), {
        notes,
        expectedVersion: game.version,
      });
      setData(g);
      setBundle(null);
      setNotes("");
      toast.success(`Version ${g.version} is live`);
    } catch (err) {
      if (isApiError(err) && err.status === 409) setConflict(true);
      else if (isNotesError(err)) setNotesError(errorMessage(err));
      else setFileError(isApiError(err) && err.code === "validation" ? `Bundle rejected: ${err.message}` : errorMessage(err));
    } finally {
      setProgress(null);
    }
  };

  /** F004: refetch the game after a 409, keeping the chosen bundle, typed notes and unsaved details. */
  const reloadGame = async () => {
    setReloading(true);
    try {
      setData(await api.getGame(game.id));
      setConflict(false);
    } catch (err) {
      setFileError(errorMessage(err));
    } finally {
      setReloading(false);
    }
  };

  /** F013: save the current version's files (owners recover their source). */
  const downloadCurrent = async () => {
    setDownloading(true);
    try {
      const { blob, filename } = await api.downloadBundle(game.id);
      if (platform.saveFile) {
        if (await platform.saveFile(filename, blob)) toast.success("Saved", filename);
      } else {
        downloadBlob(blob, filename);
      }
    } catch (err) {
      toast.error("Couldn't download the bundle", typeof err === "string" ? err : errorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const doDelete = async () => {
    setDeleting(true);
    try {
      await api.deleteGame(game.id);
      toast.success("Game deleted");
      navigate("/dashboard");
    } catch (err) {
      toast.error("Couldn't delete game", errorMessage(err));
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const busy = saving || progress !== null;
  return (
    <div className="pf-container pf-page pf-narrow">
      <PageHeader
        title="Edit game"
        breadcrumbs={[
          { label: "My games", to: "/dashboard" },
          { label: game.title, to: `/games/${game.id}` },
          { label: "Edit" },
        ]}
      />

      <form className="pf-form pf-panel" onSubmit={save} noValidate>
        <h2 className="pf-panel__title">Details</h2>
        <GameFields values={values} onChange={setValues} disabled={saving} errors={fieldErrors} />
        {saveError && <Alert>{saveError}</Alert>}
        <div className="pf-form__actions">
          <Link to={`/games/${game.id}`} className="pf-btn pf-btn--ghost">
            View game
          </Link>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={busy} aria-busy={saving || undefined}>
            {saving ? <Spinner size={14} decorative /> : null} Save changes
          </button>
        </div>
      </form>

      {game.commentSettings && (
        <section className="pf-form pf-panel" id="comment-settings" aria-labelledby="comment-settings-title">
          <h2 id="comment-settings-title" className="pf-panel__title">
            Comments
          </h2>
          <CommentSettingsForm
            gameId={game.id}
            value={game.commentSettings}
            headingId="comment-settings-title"
            onSaved={(commentSettings) => setData((prev) => ({ ...(prev ?? game), commentSettings }))}
          />
        </section>
      )}

      <section className="pf-form pf-panel">
        <h2 className="pf-panel__title">Files</h2>
        <div className="pf-form__row2">
          <div className="pf-stack">
            <span className="pf-label">Current thumbnail</span>
            <div className="pf-edit-thumb">
              <Thumbnail src={game.thumbnailUrl} seed={game.id} alt="Current thumbnail" />
            </div>
            <FileDrop label="New thumbnail" hint="PNG, JPG or WebP · ≤ 2 MB" accept={IMAGE_ACCEPT} file={thumb} onFile={setThumb} preview disabled={busy} icon="🖼" />
            <button type="button" className="pf-btn" disabled={!thumb || busy} onClick={uploadThumb}>
              Upload thumbnail
            </button>
          </div>
          <div className="pf-stack">
            <span className="pf-label">Current bundle</span>
            <p className="pf-muted pf-small">
              Version {game.version} · entry <code>{game.entry}</code> · {game.width}×{game.height}
            </p>
            <div className="pf-edit-bundle__actions">
              <Link to={`/studio?open=${encodeURIComponent(game.id)}`} className="pf-btn pf-btn--sm">
                <span aria-hidden="true">✎</span> Open in Studio
              </Link>
              <button type="button" className="pf-btn pf-btn--sm" onClick={() => void downloadCurrent()} disabled={downloading} aria-busy={downloading || undefined}>
                {downloading ? <Spinner size={12} decorative /> : null} ⬇ Download current bundle
              </button>
            </div>
            <FileDrop label="New bundle (.zip)" hint="Uploading bumps the version" accept={BUNDLE_ACCEPT} file={bundle} onFile={setBundle} disabled={busy} icon="📦" />
            <ReleaseNotesField value={notes} onChange={setNotes} disabled={busy} error={notesError} />
            <button type="button" className="pf-btn" disabled={!bundle || busy || reloading} onClick={uploadBundle}>
              Upload new version
            </button>
          </div>
        </div>
        {progress && <ProgressBar value={progress.v} label={progress.what} />}
        {conflict && (
          <div className="pf-alert pf-alert--error pf-replace__conflict" role="alert">
            <span>{REPLACE_CONFLICT_MESSAGE}</span>{" "}
            <button type="button" className="pf-btn pf-btn--sm" onClick={() => void reloadGame()} disabled={reloading} aria-busy={reloading || undefined}>
              {reloading ? <Spinner size={12} decorative /> : null} Reload
            </button>
          </div>
        )}
        {fileError && <Alert>{fileError}</Alert>}
      </section>

      <section className="pf-panel pf-danger-zone">
        <h2 className="pf-panel__title">Danger zone</h2>
        <p className="pf-muted pf-small">Deleting removes the game, its files, ratings, comments and scores.</p>
        <button type="button" className="pf-btn pf-btn--danger" onClick={() => setConfirmDelete(true)} disabled={busy}>
          Delete this game
        </button>
      </section>
      <ConfirmDialog
        open={confirmDelete}
        title={`Delete “${game.title}”?`}
        confirmLabel="Delete forever"
        danger
        busy={deleting}
        onConfirm={doDelete}
        onCancel={() => setConfirmDelete(false)}
      >
        This cannot be undone.
      </ConfirmDialog>
    </div>
  );
}
