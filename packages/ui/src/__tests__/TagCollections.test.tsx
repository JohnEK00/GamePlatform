// F036 section 0.4: the Collections with #tag games section. Kept ASCII-only.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { CollectionSummary, Page, PageQuery } from "../api/types";
import { TagCollections } from "../components/TagCollections";
import { useAuth } from "../context/auth";
import { deferred, summary } from "./collectionFixtures";
import { miaUser } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const cols = (from: number, n: number) => Array.from({ length: n }, (_, i) => summary(`c${from + i}`, `Collection ${from + i}`));
const pageOf = (items: unknown[], total: number, page = 1): Page<CollectionSummary> => ({ items: items as CollectionSummary[], total, page, perPage: 6 });

type ListFn = (tag: string, q: PageQuery) => Promise<Page<CollectionSummary>>;

async function setup(list: ListFn, opts: { me?: typeof miaUser | null; extra?: ReactNode } = {}) {
  const client = makeClient(opts.me ?? null);
  const spy = vi.spyOn(client, "listTagCollections").mockImplementation(list as typeof client.listTagCollections);
  const utils = await renderWith(
    client,
    <>
      <TagCollections tag="puzzle" />
      {opts.extra}
    </>,
    "/tags/puzzle",
    opts.me ?? null,
  );
  await act(async () => {});
  return { ...utils, client, spy };
}

const section = () => document.querySelector<HTMLElement>("section.pf-tag-collections");
const cardTitles = () => Array.from(document.querySelectorAll(".pf-collection-card__link")).map((a) => a.textContent);
const more = () => screen.getByRole("button", { name: /Show more collections/ });

describe("TagCollections: first page", () => {
  it("the heading with the count, the request, the markup and the grid", async () => {
    const { spy } = await setup(async () => pageOf(cols(1, 6), 8));
    expect(spy).toHaveBeenCalledWith("puzzle", { page: 1, perPage: 6 });
    const sec = section()!;
    expect(sec.className).toBe("pf-shelf pf-tag-collections");
    expect(sec.getAttribute("aria-labelledby")).toBe("pf-tag-collections-title");
    const h2 = screen.getByRole("heading", { level: 2, name: "Collections with #puzzle games 8" });
    expect(h2.id).toBe("pf-tag-collections-title");
    expect(h2.className).toBe("pf-section-title");
    expect(h2.getAttribute("tabindex")).toBe("-1");
    expect(h2.querySelector("span")!.className).toBe("pf-muted pf-section-title__count");
    expect(sec.querySelectorAll(".pf-collection-grid .pf-collection-card")).toHaveLength(6);
    const btn = more();
    expect(btn.className).toBe("pf-btn pf-btn--sm");
    expect(btn.parentElement!.className).toBe("pf-tag-collections__more");
  });

  it("no button when everything is loaded", async () => {
    await setup(async () => pageOf(cols(1, 3), 3));
    expect(section()).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Show more collections/ })).toBeNull();
  });

  it("hidden while loading", async () => {
    const d = deferred<Page<CollectionSummary>>();
    await setup(() => d.promise);
    expect(section()).toBeNull();
    await act(async () => d.resolve(pageOf(cols(1, 2), 2)));
    expect(section()).not.toBeNull();
  });

  it("hidden when empty, or with only invalid items", async () => {
    await setup(async () => pageOf([], 0));
    expect(section()).toBeNull();
  });

  it("drops invalid items", async () => {
    await setup(async () => pageOf([{ id: "x" }, null, ...cols(1, 2)], 3));
    expect(cardTitles()).toEqual(["Collection 1", "Collection 2"]);
  });

  it("hidden on an error or a 404 (older server), with a console warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await setup(async () => {
      throw new ApiError("not_found", "nope", 404);
    });
    expect(section()).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it("all invalid: hidden", async () => {
    await setup(async () => pageOf([{ id: 1 }], 1));
    expect(section()).toBeNull();
  });
});

describe("TagCollections: Show more collections", () => {
  it("loads page 2, appends, drops duplicates and focuses the first new card link", async () => {
    const d = deferred<Page<CollectionSummary>>();
    const { spy } = await setup(async (_t, q) => (q.page === 1 ? pageOf(cols(1, 6), 9) : d.promise));
    more().focus();
    fireEvent.click(more());
    expect(spy).toHaveBeenLastCalledWith("puzzle", { page: 2, perPage: 6 });
    expect(more().getAttribute("aria-disabled")).toBe("true");
    expect(more().querySelector(".pf-spinner")).not.toBeNull();
    // Clicks are ignored while it loads.
    fireEvent.click(more());
    expect(spy).toHaveBeenCalledTimes(2);
    await act(async () => d.resolve(pageOf([...cols(6, 1), ...cols(7, 3)], 9, 2)));
    expect(cardTitles()).toEqual(["Collection 1", "Collection 2", "Collection 3", "Collection 4", "Collection 5", "Collection 6", "Collection 7", "Collection 8", "Collection 9"]);
    expect(screen.queryByRole("button", { name: /Show more collections/ })).toBeNull();
    expect(document.activeElement!.textContent).toBe("Collection 7");
    expect(document.activeElement!.className).toBe("pf-collection-card__link");
  });

  it("focuses the first new card even while more pages remain", async () => {
    await setup(async (_t, q) => (q.page === 1 ? pageOf(cols(1, 6), 20) : pageOf(cols(7, 6), 20, 2)));
    more().focus();
    fireEvent.click(more());
    await act(async () => {});
    expect(document.activeElement!.textContent).toBe("Collection 7");
    expect(more()).toBeTruthy();
  });

  it("a page with nothing new clamps the total so the button goes away", async () => {
    await setup(async (_t, q) => (q.page === 1 ? pageOf(cols(1, 6), 12) : pageOf(cols(1, 6), 12, 2)));
    fireEvent.click(more());
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /Show more collections/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Collections with #puzzle games 6" })).toBeTruthy();
  });

  it("a failure keeps the cards, announces Couldn't load more with Retry (focused), and Retry repeats the load", async () => {
    let fail = true;
    const { spy } = await setup(async (_t, q) => {
      if (q.page === 1) return pageOf(cols(1, 6), 9);
      if (fail) throw new ApiError("internal", "Boom", 500);
      return pageOf(cols(7, 3), 9, 2);
    });
    const status = section()!.querySelector('[role="status"]')!;
    expect(status.className).toBe("pf-sr-only");
    expect(status.textContent).toBe("");
    more().focus();
    fireEvent.click(more());
    await act(async () => {});
    expect(cardTitles()).toHaveLength(6);
    expect(status.textContent).toContain("Couldn't load more: Boom");
    expect(status.className).toBe("pf-load-error pf-muted pf-small");
    const retry = within(status as HTMLElement).getByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);
    expect(screen.queryByRole("button", { name: /Show more collections/ })).toBeNull();
    fail = false;
    fireEvent.click(retry);
    await act(async () => {});
    expect(spy).toHaveBeenLastCalledWith("puzzle", { page: 2, perPage: 6 });
    expect(cardTitles()).toHaveLength(9);
    expect(status.textContent).toBe("");
  });

  it("focus elsewhere on the page is left alone", async () => {
    await setup(async (_t, q) => (q.page === 1 ? pageOf(cols(1, 6), 12) : pageOf(cols(7, 6), 12, 2)), {
      extra: <input aria-label="elsewhere" />,
    });
    fireEvent.click(more());
    const other = screen.getByRole("textbox", { name: "elsewhere" });
    other.focus();
    await act(async () => {});
    expect(document.activeElement).toBe(other);
  });
});

function SignIn() {
  const { setUser } = useAuth();
  return (
    <button type="button" onClick={() => setUser(miaUser)}>
      sign in
    </button>
  );
}

describe("TagCollections: viewer", () => {
  it("reloads on sign-in", async () => {
    let n = 0;
    const { spy } = await setup(
      async () => {
        n++;
        return pageOf(cols(1, 2).map((c) => ({ ...c, gameCount: n })), 2);
      },
      { extra: <SignIn /> },
    );
    expect(spy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "sign in" }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy).toHaveBeenLastCalledWith("puzzle", { page: 1, perPage: 6 });
  });

  it("waits for the session before the first request", async () => {
    const { spy, client } = await setup(async () => pageOf(cols(1, 1), 1), { me: miaUser });
    expect(client.me).toHaveBeenCalled();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
