import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { Breadcrumbs, PageHeader } from "../components/PageHeader";

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("Breadcrumbs (F034)", () => {
  it("renders nav > ol with links for all but the last, which is current and not a link", () => {
    wrap(
      <Breadcrumbs
        items={[
          { label: "My games", to: "/dashboard" },
          { label: "Space Dodge", to: "/games/g1" },
          { label: "Edit" },
        ]}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav.classList.contains("pf-breadcrumbs")).toBe(true);
    const ol = nav.querySelector(":scope > ol")!;
    expect(ol).not.toBeNull();
    const lis = Array.from(ol.children);
    expect(lis).toHaveLength(3);
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("title")])).toEqual([
      ["My games", "/dashboard", "My games"],
      ["Space Dodge", "/games/g1", "Space Dodge"],
    ]);
    const last = lis[2];
    expect(last.querySelector("a")).toBeNull();
    const current = last.querySelector('[aria-current="page"]')!;
    expect(current.textContent).toBe("Edit");
    const seps = Array.from(nav.querySelectorAll(".pf-breadcrumbs__sep"));
    expect(seps).toHaveLength(2);
    for (const s of seps) {
      expect(s.getAttribute("aria-hidden")).toBe("true");
      expect(s.textContent).toBe("›");
    }
  });

  it("a non-last crumb without `to` is a plain span", () => {
    wrap(<Breadcrumbs items={[{ label: "Somewhere" }, { label: "Here" }]} />);
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav.querySelector("a")).toBeNull();
    expect(nav.querySelector('span[title="Somewhere"]')!.textContent).toBe("Somewhere");
  });

  it("renders nothing for one item", () => {
    const { container } = wrap(<Breadcrumbs items={[{ label: "Only", to: "/x" }]} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("PageHeader (F034)", () => {
  it("plain: header.pf-pagehead with eyebrow, h1 and description", () => {
    wrap(<PageHeader eyebrow="About" title="Title" description="Desc" />);
    const header = document.querySelector("header")!;
    expect(header.className).toBe("pf-pagehead");
    expect(Array.from(header.children).map((c) => c.tagName + "." + c.className)).toEqual(["P.pf-eyebrow", "H1.", "P.pf-muted"]);
    expect(screen.getByRole("heading", { level: 1, name: "Title" }).getAttribute("tabindex")).toBeNull();
  });

  it("with actions: pf-pagehead--row and .pf-pagehead__actions", () => {
    wrap(<PageHeader title="My games" className="extra" actions={<button type="button">Act</button>} breadcrumbs={[{ label: "A", to: "/a" }, { label: "B" }]} />);
    const header = document.querySelector("header")!;
    expect(header.classList.contains("pf-pagehead")).toBe(true);
    expect(header.classList.contains("pf-pagehead--row")).toBe(true);
    expect(header.classList.contains("extra")).toBe(true);
    expect(header.firstElementChild!.classList.contains("pf-breadcrumbs")).toBe(true);
    const actions = header.querySelector(".pf-pagehead__actions")!;
    expect(actions.textContent).toBe("Act");
    expect(header.children[1].querySelector("h1")!.textContent).toBe("My games");
  });

  it("headingRef gives the h1 tabIndex=-1 and the ref; headingId and children render", () => {
    const ref = createRef<HTMLHeadingElement>();
    wrap(
      <PageHeader title="T" headingRef={ref} headingId="t-id">
        <nav aria-label="Tabs">tabs</nav>
      </PageHeader>,
    );
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.getAttribute("tabindex")).toBe("-1");
    expect(h1.id).toBe("t-id");
    expect(ref.current).toBe(h1);
    expect(document.querySelector("header")!.lastElementChild!.getAttribute("aria-label")).toBe("Tabs");
  });
});
