// F042b (F040 spec section 0.11): collection cards by a blocked owner collapse. ASCII only.
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlockRevealProvider } from "../components/Block";
import { CollectionCard, CollectionGrid } from "../components/CollectionCard";
import { miaRef, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { summary } from "./collectionFixtures";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("CollectionCard F042b", () => {
  it("a blocked owner's card collapses with the exact texts, in its grid cell", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(
      client,
      <CollectionGrid collections={[summary("c1", "Sam's picks", { owner: samRef }), summary("c2", "Other picks")]} />,
      "/tags/puzzle",
      miaUser,
    );
    const grid = document.querySelector(".pf-collection-grid")!;
    const ph = grid.querySelector<HTMLElement>(":scope > .pf-blocked-item")!;
    expect(ph.getAttribute("data-kind")).toBe("collection");
    expect(ph.getAttribute("data-blocked-item")).toBe("collection:c1");
    expect(ph.getAttribute("data-blocked-user")).toBe("sam");
    expect(ph.querySelector("p")!.textContent).toBe("Hidden: you blocked @sam.");
    const show = screen.getByRole("button", { name: "Show collection by @sam" });
    expect(show.textContent).toBe("Show collection");
    expect(screen.queryByText("Sam's picks")).toBeNull();
    // The other card is unchanged; the grid keeps one cell per collection.
    expect(screen.getByRole("link", { name: "Other picks" })).toBeTruthy();
    expect(grid.children).toHaveLength(2);
  });

  it("Show collection reveals the card and focuses its title link", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(client, <CollectionCard collection={summary("c1", "Sam's picks", { owner: samRef })} />, "/", miaUser);
    fireEvent.click(screen.getByRole("button", { name: "Show collection by @sam" }));
    const link = screen.getByRole("link", { name: "Sam's picks" });
    expect(document.activeElement).toBe(link);
    expect(document.querySelector(".pf-blocked-item")).toBeNull();
  });

  it("your own card and cards inside BlockRevealProvider never collapse; signed out never", async () => {
    const { client } = blockClient(miaUser, [samRef.id, miaRef.id]);
    const r = await renderWith(
      client,
      <>
        <CollectionCard collection={summary("c1", "My picks", { owner: miaRef })} />
        <BlockRevealProvider>
          <CollectionCard collection={summary("c2", "Sam's picks", { owner: samRef })} />
        </BlockRevealProvider>
      </>,
      "/",
      miaUser,
    );
    expect(screen.getByRole("link", { name: "My picks" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sam's picks" })).toBeTruthy();
    expect(document.querySelector(".pf-blocked-item")).toBeNull();
    r.unmount();
    localStorage.clear();
    const anon = blockClient(null, [samRef.id]);
    await renderWith(anon.client, <CollectionCard collection={summary("c2", "Sam's picks", { owner: samRef })} />);
    expect(screen.getByRole("link", { name: "Sam's picks" })).toBeTruthy();
  });
});
