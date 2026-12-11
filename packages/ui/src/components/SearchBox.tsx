import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { BROWSE_PATH } from "../home";
import { parseSearchType, SEARCH_PATH, SEARCH_Q_MAX, searchPath } from "../search";

// ASCII-safe source: typographic characters are built from their code points.
const ICON = String.fromCodePoint(0x2315);
const PLACEHOLDER = `Search games, people${String.fromCodePoint(0x2026)}`;

/** The pages whose `?q=` the header box mirrors (F032 `/browse`, F033 `/search`). */
const mirrors = (pathname: string) => pathname === BROWSE_PATH || pathname === SEARCH_PATH;

/**
 * The header search (wide header or menu sheet; only one is ever mounted, so the id is unique). F033: submits to
 * `/search?q=`, keeping `?type=` when already on `/search`; a blank box opens `/search`.
 */
export function SearchBox({ onDone }: { onDone?: () => void }) {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [q, setQ] = useState(mirrors(location.pathname) ? params.get("q") ?? "" : "");
  useEffect(() => {
    setQ(mirrors(location.pathname) ? params.get("q") ?? "" : "");
  }, [location.pathname, params]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const type = location.pathname === SEARCH_PATH ? parseSearchType(params.get("type")) : undefined;
    navigate(searchPath({ q, type }));
    onDone?.();
  };
  return (
    <form className="pf-search" role="search" onSubmit={submit}>
      <label htmlFor="pf-search-input" className="pf-sr-only">
        Search
      </label>
      <span className="pf-search__icon" aria-hidden="true">
        {ICON}
      </span>
      <input
        id="pf-search-input"
        type="search"
        placeholder={PLACEHOLDER}
        maxLength={SEARCH_Q_MAX}
        autoComplete="off"
        enterKeyHint="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
    </form>
  );
}
