// REVIEW-2026-12-13-15 L2: a busy 503 must not hide the tag page's collections like a 404. Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { CollectionSummary, Page, PageQuery } from "../api/types";
import { TagCollections } from "../components/TagCollections";
import { deferred, summary } from "./collectionFixtures";
import { makeClient, renderWith } from "./postRender";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const cols = (from: number, n: number) => Array.from({ length: n }, (_, i) => summary(`c${from + i}`, `Collection ${from + i}`));
const pageOf = (items: unknown[], total: number): Page<CollectionSummary> => ({ items: items as CollectionSummary[], total, page: 1, perPage: 6 });
const busy = (retryAfter?: number) => new ApiError("unavailable", "Search is busy", 503, retryAfter);

type ListFn = (tag: string, q: PageQuery) => Promise<Page<CollectionSummary>>;

async function setup(list: ListFn) {
  const client = makeClient(null);
  const spy = vi.spyOn(client, "listTagCollections").mockImplementation(list as typeof client.listTagCollections);
  const utils = await renderWith(
    client,
    <main id="pf-main">
      <h1>#puzzle</h1>
      <TagCollections tag="puzzle" />
    </main>,
    "/tags/puzzle",
    null,
  );
  await act(async () => {});
  return { ...utils, spy };
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

const section = () => document.querySelector<HTMLElement>("section.pf-tag-collections");
const cardTitles = () => Array.from(document.querySelectorAll(".pf-collection-card__link")).map((a) => a.textContent);
const status = () => section()!.querySelector<HTMLElement>('[role="status"]')!;
const retry = () => within(status()).getByRole("button", { name: /Retry/ });

/** Replies in order; the last reply repeats. */
function replies(...rs: Array<Page<CollectionSummary> | Error>): ListFn {
  let i = 0;
  return async () => {
    const r = rs[Math.min(i++, rs.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
}

describe("TagCollections: a busy server (503 with Retry-After)", () => {
  it("retries once after Retry-After and shows the cards", async () => {
    const { spy } = await setup(replies(busy(1), pageOf(cols(1, 2), 2)));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(section()).toBeNull();
    await advance(999);
    expect(spy).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith("puzzle", { page: 1, perPage: 6 });
    expect(cardTitles()).toEqual(["Collection 1", "Collection 2"]);
  });

  it("caps the wait at 5 s", async () => {
    const { spy } = await setup(replies(busy(30), pageOf(cols(1, 1), 1)));
    await advance(4999);
    expect(spy).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(cardTitles()).toEqual(["Collection 1"]);
  });

  it("a second failure shows the section with Couldn't load collections and a Retry; Retry loads the cards", async () => {
    const d = deferred<Page<CollectionSummary>>();
    let n = 0;
    const { spy } = await setup(async () => {
      n++;
      if (n <= 2) throw busy(1);
      return d.promise;
    });
    await advance(1000);
    expect(spy).toHaveBeenCalledTimes(2);
    const sec = section()!;
    expect(sec).not.toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Collections with #puzzle games" })).toBeTruthy();
    expect(cardTitles()).toEqual([]);
    expect(status().className).toBe("pf-load-error pf-muted pf-small");
    expect(status().textContent).toContain("Couldn't load collections: Search is busy");
    // No further automatic retry.
    await advance(10000);
    expect(spy).toHaveBeenCalledTimes(2);

    const btn = retry();
    btn.focus();
    fireEvent.click(btn);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.querySelector(".pf-spinner")).not.toBeNull();
    expect(status().textContent).toContain("Loading collections");
    // Clicks are ignored while it loads.
    fireEvent.click(btn);
    expect(spy).toHaveBeenCalledTimes(3);
    await act(async () => d.resolve(pageOf(cols(1, 3), 3)));
    expect(cardTitles()).toEqual(["Collection 1", "Collection 2", "Collection 3"]);
    expect(screen.getByRole("heading", { level: 2, name: "Collections with #puzzle games 3" })).toBeTruthy();
    // The focused Retry went away: focus moves to the first card.
    expect(document.activeElement!.textContent).toBe("Collection 1");
  });

  it("a Retry that fails again keeps the error line and the focused Retry", async () => {
    await setup(replies(busy(1)));
    await advance(1000);
    const btn = retry();
    btn.focus();
    fireEvent.click(btn);
    await act(async () => {});
    expect(status().textContent).toContain("Couldn't load collections: Search is busy");
    expect(retry()).toBe(btn);
    expect(btn.getAttribute("aria-disabled")).toBe("false");
    expect(document.activeElement).toBe(btn);
    // A manual Retry doesn't schedule another automatic one.
    await advance(10000);
    expect(status().textContent).toContain("Couldn't load collections");
  });

  it("a Retry that finds nothing hides the section and focuses the page heading", async () => {
    await setup(replies(busy(1), busy(1), pageOf([], 0)));
    await advance(1000);
    const btn = retry();
    btn.focus();
    fireEvent.click(btn);
    await act(async () => {});
    expect(section()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("no pending retry runs after unmount", async () => {
    const { spy, unmount } = await setup(replies(busy(2), pageOf(cols(1, 1), 1)));
    unmount();
    await advance(5000);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("TagCollections: other first-load errors", () => {
  it("a 503 without Retry-After shows the error line at once, with no automatic retry", async () => {
    const { spy } = await setup(replies(busy()));
    expect(status().textContent).toContain("Couldn't load collections");
    await advance(10000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a 500 shows the error line at once", async () => {
    const { spy } = await setup(replies(new ApiError("internal", "Boom", 500)));
    expect(status().textContent).toContain("Couldn't load collections: Boom");
    expect(retry()).toBeTruthy();
    await advance(10000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a 404 (older server) still hides the section, with no retry", async () => {
    const { spy } = await setup(replies(new ApiError("not_found", "nope", 404, 1)));
    expect(section()).toBeNull();
    await advance(10000);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(section()).toBeNull();
  });
});

describe("ApiClient: 503 Retry-After", () => {
  it("keeps Retry-After on a 503 unavailable", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: "unavailable", message: "Search is busy" } }), {
          status: 503,
          headers: { "Content-Type": "application/json", "Retry-After": "2" },
        }),
    );
    const client = new ApiClient({ baseUrl: "http://api.test/", token: null, fetch: fetchMock as unknown as typeof fetch });
    const err = await client.listTagCollections("puzzle", { page: 1, perPage: 6 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(503);
    expect((err as ApiError).code).toBe("unavailable");
    expect((err as ApiError).retryAfter).toBe(2);
  });

  it("no Retry-After on a 503: retryAfter stays undefined", async () => {
    const fetchMock = vi.fn(async () => new Response("Service Unavailable", { status: 503 }));
    const client = new ApiClient({ baseUrl: "http://api.test/", token: null, fetch: fetchMock as unknown as typeof fetch });
    const err = (await client.health().catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(503);
    expect(err.retryAfter).toBeUndefined();
  });
});
