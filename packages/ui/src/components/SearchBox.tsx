import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { BROWSE_PATH, browsePath } from "../home";

/** The header search (wide header or menu sheet; only one is ever mounted, so the id is unique). */
export function SearchBox({ onDone }: { onDone?: () => void }) {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  // F032: the full grid lives on /browse, so the box mirrors ?q there (and submits there).
  const [q, setQ] = useState(location.pathname === BROWSE_PATH ? params.get("q") ?? "" : "");
  useEffect(() => {
    if (location.pathname === BROWSE_PATH) setQ(params.get("q") ?? "");
  }, [location.pathname, params]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    navigate(browsePath({ q }));
    onDone?.();
  };
  return (
    <form className="pf-search" role="search" onSubmit={submit}>
      <label htmlFor="pf-search-input" className="pf-sr-only">
        Search games
      </label>
      <span className="pf-search__icon" aria-hidden="true">
        {"⌕"}
      </span>
      <input id="pf-search-input" type="search" placeholder={"Search games…"} value={q} onChange={(e) => setQ(e.target.value)} />
    </form>
  );
}
