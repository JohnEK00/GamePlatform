import type { ReactNode, Ref } from "react";
import { Link } from "react-router-dom";

/** One breadcrumb. Every crumb but the last needs `to`; the last is the current page. */
export type Crumb = { label: string; to?: string };

/** F034: `My games > Space Dodge > Edit`. Renders nothing for fewer than two items. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  if (items.length < 2) return null;
  const lastIndex = items.length - 1;
  return (
    <nav aria-label="Breadcrumb" className="pf-breadcrumbs">
      <ol>
        {items.map((c, i) =>
          i === lastIndex ? (
            <li key={i}>
              <span aria-current="page">{c.label}</span>
            </li>
          ) : (
            <li key={i}>
              {c.to ? (
                <Link to={c.to} title={c.label}>
                  {c.label}
                </Link>
              ) : (
                <span title={c.label}>{c.label}</span>
              )}
              <span className="pf-breadcrumbs__sep" aria-hidden="true">
                {"›"}
              </span>
            </li>
          ),
        )}
      </ol>
    </nav>
  );
}

export type PageHeaderProps = {
  /** The h1 content. */
  title: ReactNode;
  /** `<p className="pf-eyebrow">` above the h1. */
  eyebrow?: ReactNode;
  /** `<p className="pf-muted">` below the h1. */
  description?: ReactNode;
  /** Rendered first, above everything. */
  breadcrumbs?: Crumb[];
  /** Right side; adds `pf-pagehead--row`. */
  actions?: ReactNode;
  /** When set, the h1 gets `tabIndex={-1}` (programmatic focus target). */
  headingRef?: Ref<HTMLHeadingElement>;
  headingId?: string;
  /** Extra classes on `<header>`. */
  className?: string;
  /** After the title block (tabs, notes). */
  children?: ReactNode;
};

/** F034: the standard page header (`header.pf-pagehead`). */
export function PageHeader({ title, eyebrow, description, breadcrumbs, actions, headingRef, headingId, className, children }: PageHeaderProps) {
  const extra = className ? className.split(/\s+/).filter(Boolean) : [];
  const row = !!actions || extra.includes("pf-pagehead--row");
  const cls = ["pf-pagehead", ...(actions ? ["pf-pagehead--row"] : []), ...extra.filter((c) => !(actions && c === "pf-pagehead--row"))].join(" ");
  const titleBlock = (
    <>
      {eyebrow != null && eyebrow !== false && <p className="pf-eyebrow">{eyebrow}</p>}
      <h1 ref={headingRef} id={headingId} tabIndex={headingRef ? -1 : undefined}>
        {title}
      </h1>
      {description != null && description !== false && <p className="pf-muted">{description}</p>}
    </>
  );
  return (
    <header className={cls}>
      {breadcrumbs && <Breadcrumbs items={breadcrumbs} />}
      {row ? (
        <>
          <div>{titleBlock}</div>
          {actions && <div className="pf-pagehead__actions">{actions}</div>}
        </>
      ) : (
        titleBlock
      )}
      {children}
    </header>
  );
}
