// F059 section 0.11: "From #{tag}" labels on feed items. ASCII only.
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { FeedItem as FeedItemData } from "../api/types";
import { FeedItem } from "../components/FeedItem";
import { WebGameProviders } from "../WebGameApp";
import { game } from "./collectionFixtures";
import { miaRef, post } from "./postFixtures";

afterEach(() => {
  vi.restoreAllMocks();
});

const gameItem = (over: Partial<FeedItemData> & Record<string, unknown> = {}): FeedItemData =>
  ({
    id: "10",
    kind: "gamePublished",
    actor: miaRef,
    game: game("g1", "Space Dodge"),
    reason: "following",
    createdAt: "2026-11-01T10:00:00.000Z",
    version: 1,
    score: null,
    achievement: null,
    ...over,
  }) as FeedItemData;

const postItem = (over: Partial<FeedItemData> & Record<string, unknown> = {}): FeedItemData =>
  ({
    id: "11",
    kind: "postCreated",
    actor: miaRef,
    game: null,
    reason: "following",
    createdAt: "2026-11-01T10:00:00.000Z",
    version: null,
    score: null,
    achievement: null,
    post: post("p1", { body: "New level" }),
    ...over,
  }) as FeedItemData;

function show(item: FeedItemData) {
  const client = new ApiClient({ baseUrl: "http://api.test" });
  return render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <FeedItem item={item} />
      </MemoryRouter>
    </WebGameProviders>,
  ).container;
}

describe("FeedItem F059", () => {
  it("a game item with reason tag shows From #puzzle with a link to the tag page", () => {
    const c = show(gameItem({ reason: "tag", tag: "puzzle" }));
    const label = c.querySelector(".pf-feeditem__meta span.pf-feeditem__tag")!;
    expect(label.textContent).toBe("From #puzzle");
    const a = label.querySelector("a")!;
    expect(a.textContent).toBe("#puzzle");
    expect(a.getAttribute("href")).toBe("/tags/puzzle");
  });

  it("a post item shows p.pf-post__context as the article's first child, with the link", () => {
    const c = show(postItem({ reason: "tag", tag: "puzzle" }));
    const article = c.querySelector("article.pf-post")!;
    const first = article.firstElementChild!;
    expect(first.tagName).toBe("P");
    expect(first.className).toBe("pf-post__context pf-muted pf-small");
    expect(first.textContent).toBe("From #puzzle");
    const a = first.querySelector("a.pf-post__context-tag")!;
    expect(a.textContent).toBe("#puzzle");
    expect(a.getAttribute("href")).toBe("/tags/puzzle");
  });

  it("reason favorite is unchanged", () => {
    const c = show(gameItem({ reason: "favorite", tag: null }));
    const labels = Array.from(c.querySelectorAll(".pf-feeditem__tag")).map((e) => e.textContent);
    expect(labels).toEqual(["From your favorites"]);
  });

  it("following: no label", () => {
    expect(show(gameItem({ reason: "following", tag: null })).querySelector(".pf-feeditem__tag")).toBeNull();
    expect(show(postItem({ reason: "following", tag: null })).querySelector(".pf-post__context")).toBeNull();
  });

  for (const [name, over] of [
    ["missing", {}],
    ["null", { tag: null }],
    ["invalid", { tag: "Tower Defense" }],
  ] as const) {
    it(`tag ${name}: no label`, () => {
      const g = show(gameItem({ reason: "tag", ...over }));
      expect(g.querySelector(".pf-feeditem__tag")).toBeNull();
      expect(g.querySelector(".pf-feeditem__text")!.textContent).toBe("Mia published Space Dodge");
      const p = show(postItem({ reason: "tag", ...over }));
      expect(p.querySelector(".pf-post__context")).toBeNull();
      expect(p.querySelector("article.pf-post")).not.toBeNull();
    });
  }
});
