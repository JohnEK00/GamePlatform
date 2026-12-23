// F036 sections 0.2, 0.3 and 0.10: the public tag page at /tags/{tag}.
// Note: this file is kept ASCII-only on purpose (non-ASCII code points are written as numbers).

import { useRef, type ReactNode } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import type { GameSort, GameSummary } from "../api/types";
import { EmptyState, ErrorState, Pagination } from "../components/common";
import { CopyLinkButton } from "../components/CopyLinkButton";
import { FollowTagButton } from "../components/FollowTag";
import { GameGrid } from "../components/GameCard";
import { PageHeader } from "../components/PageHeader";
import { ToggleGroup, type TabItem } from "../components/Tabs";
import { TagCollections } from "../components/TagCollections";
import { TagPosts } from "../components/TagPosts";
import { useApi, useConfig } from "../context/config";
import { isHashtag } from "../hashtags";
import { TAGS_INDEX_PATH } from "../search";
import { appShareUrl } from "../share";
import { normaliseTag, TAG_PAGE_PER_PAGE, tagGamesText, tagPath } from "../tags";
import { parsePage, useAsync, useDocumentTitle } from "../util";
import { BROWSE_SORTS } from "./BrowsePage";

const TAG_ICON = String.fromCodePoint(0x1f3f7);
const SORT_ITEMS: TabItem<GameSort>[] = BROWSE_SORTS.map((s) => ({ value: s.key, label: s.label }));

/** A `?sort=` value parsed like Browse: one of the six F032 sorts, anything else is `new`. */
function parseSort(v: string | null): GameSort {
  return BROWSE_SORTS.some((s) => s.key === v) ? (v as GameSort) : "new";
}

/**
 * F036 `/tags/{tag}?sort=&page=`: the tag's header (breadcrumbs, `#tag`, the game count and Copy link), its sortable
 * game grid, the posts that use `#tag` (F054) and the public collections featuring its games. A tag in another case or with surrounding spaces is
 * replaced by the canonical path (keeping `sort` and `page`); a blank tag goes to the tags index.
 */
export function TagPage() {
  const { tag: raw = "" } = useParams();
  const [params] = useSearchParams();
  const tag = normaliseTag(raw);
  if (!tag) return <Navigate replace to={TAGS_INDEX_PATH} />;
  if (tag !== raw) {
    const sortParam = params.get("sort");
    const sort = sortParam !== null && BROWSE_SORTS.some((s) => s.key === sortParam) ? sortParam : undefined;
    return <Navigate replace to={tagPath(tag, { sort, page: parsePage(params.get("page")) })} />;
  }
  // Keyed by tag: moving to another tag page starts from a clean state (no stale grid or count).
  return <TagPageView key={tag} tag={tag} />;
}

type Loaded = { items: GameSummary[]; total: number; perPage: number; sort: GameSort; page: number };

function TagPageView({ tag }: { tag: string }) {
  const api = useApi();
  const config = useConfig();
  const [params, setParams] = useSearchParams();
  const sort = parseSort(params.get("sort"));
  const page = parsePage(params.get("page"));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const title = `#${tag}`;
  useDocumentTitle(title);

  const games = useAsync<Loaded>(
    () =>
      api.listGames({ tag, sort, page, perPage: TAG_PAGE_PER_PAGE }).then((r) => {
        const items = Array.isArray(r?.items) ? r.items : [];
        const t = Number(r?.total);
        const pp = Number(r?.perPage);
        return {
          items,
          total: Number.isFinite(t) && t >= 0 ? Math.max(t, items.length) : items.length,
          perPage: Number.isFinite(pp) && pp > 0 ? pp : TAG_PAGE_PER_PAGE,
          sort,
          page,
        };
      }),
    [api, tag, sort, page],
  );

  const update = (patch: { sort?: GameSort | null; page?: number | null }) => {
    const next = new URLSearchParams(params);
    if ("sort" in patch) {
      if (!patch.sort || patch.sort === "new") next.delete("sort");
      else next.set("sort", patch.sort);
    }
    // Any change but paging starts again from page 1.
    if (typeof patch.page === "number" && patch.page > 1) next.set("page", String(patch.page));
    else next.delete("page");
    setParams(next);
  };

  const focusHeading = () => {
    const h = headingRef.current;
    if (!h) return;
    h.focus({ preventScroll: true });
    if (typeof h.scrollIntoView === "function") h.scrollIntoView({ block: "start" });
  };

  const data = games.data;
  const ok = !games.error && !games.loading && data !== undefined;
  // The count follows the sort it was loaded for, so it doesn't flicker while the next sort loads.
  const description = !games.error && data !== undefined ? tagGamesText(data.total, data.sort) : undefined;

  let body: ReactNode;
  if (games.error) {
    body = <ErrorState headingLevel={2} error={games.error} onRetry={games.reload} />;
  } else if (!ok) {
    body = <GameGrid loading />;
  } else if (data.items.length > 0) {
    body = <GameGrid games={data.items} highlight={sort === "trending" ? "trending" : undefined} />;
  } else if (page > 1) {
    body = (
      <EmptyState headingLevel={2} title="No more games">
        <Link to={tagPath(tag, { sort })}>Back to the first page</Link>
      </EmptyState>
    );
  } else if (sort === "updated") {
    body = (
      <EmptyState
        headingLevel={2}
        icon={TAG_ICON}
        title={`No updated #${tag} games yet`}
        action={
          <button
            type="button"
            className="pf-btn"
            onClick={() => {
              update({ sort: null, page: null });
              // The button goes away with the empty state: keep keyboard focus on the page.
              headingRef.current?.focus({ preventScroll: true });
            }}
          >
            {`Show all #${tag} games`}
          </button>
        }
      >
        Games show up here after their creators publish an update.
      </EmptyState>
    );
  } else {
    body = (
      <EmptyState
        headingLevel={2}
        icon={TAG_ICON}
        title={`No games tagged #${tag} yet`}
        action={
          <Link className="pf-btn pf-btn--primary" to={TAGS_INDEX_PATH}>
            See all tags
          </Link>
        }
      >
        {`Games appear here when their creators add the #${tag} tag.`}
      </EmptyState>
    );
  }

  return (
    <div className="pf-container pf-page pf-tag-page">
      <PageHeader
        breadcrumbs={[{ label: "Tags", to: TAGS_INDEX_PATH }, { label: title }]}
        title={title}
        headingRef={headingRef}
        description={description}
        actions={
          <>
            {/* F059: the header's one primary action, for tags posts can use. */}
            {isHashtag(tag) && <FollowTagButton tag={tag} />}
            <CopyLinkButton url={appShareUrl(config, tagPath(tag))} />
          </>
        }
      />
      {/* A sort order, not tabs: a toggle-button group (aria-pressed). Focus stays on the pressed toggle. */}
      <ToggleGroup label="Sort games" items={SORT_ITEMS} value={sort} onChange={(k) => update({ sort: k })} className="pf-tag-page__sorts" />
      {body}
      {ok && data.items.length > 0 && (
        <Pagination
          page={page}
          total={data.total}
          perPage={data.perPage}
          onPage={(p) => {
            update({ sort, page: p });
            focusHeading();
          }}
        />
      )}
      {/* F054: posts change daily and collections rarely, so the posts come first. */}
      <TagPosts key={`posts:${tag}`} tag={tag} />
      <TagCollections key={tag} tag={tag} />
    </div>
  );
}
