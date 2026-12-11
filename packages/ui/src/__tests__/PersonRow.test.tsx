// F033 PersonRow. Kept ASCII-only: typographic characters are built with String.fromCodePoint.
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PersonResult } from "../api/types";
import { PersonRow, PersonRowSkeleton } from "../components/PersonRow";
import { viewer } from "./creatorFixtures";
import { makeClient, renderWith } from "./postRender";
import { person } from "./searchFixtures";

const DOT = String.fromCodePoint(0xb7);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function show(p: PersonResult, signedIn = false) {
  const me = signedIn ? viewer : null;
  return renderWith(makeClient(me), <PersonRow person={p} />, "/search?q=mia&type=people", me);
}

describe("PersonRow (F033)", () => {
  it("h3 name links to the profile, @username, stats without games", async () => {
    await show(person("mia", { followers: 1 }));
    const row = screen.getByRole("article", { name: "Mia" });
    expect(row.className).toBe("pf-person-row");
    expect(row.getAttribute("aria-labelledby")).toBe("person-id-mia-name");
    const h3 = within(row).getByRole("heading", { level: 3 });
    expect(h3.id).toBe("person-id-mia-name");
    expect(h3.className).toBe("pf-person-row__name");
    expect(within(h3).getByRole("link", { name: "Mia" }).getAttribute("href")).toBe("/u/mia");
    expect(within(row).getByText("@mia")).toBeTruthy();
    expect(within(row).getByText("1 follower")).toBeTruthy();
    expect(row.querySelector(".pf-person-row__bio")).toBeNull();
  });

  it("falls back to the username without a display name; stats with games; the bio when non-empty", async () => {
    await show(person("kai", { user: { id: "k", username: "kai", displayName: "", avatarUrl: null }, games: 3, followers: 12, bioExcerpt: "Makes puzzle games." }));
    const row = screen.getByRole("article", { name: "kai" });
    expect(within(row).getByText(`3 games ${DOT} 12 followers`)).toBeTruthy();
    expect(row.querySelector(".pf-person-row__bio")!.textContent).toBe("Makes puzzle games.");
  });

  it("the avatar link is hidden from assistive tech and out of the tab order", async () => {
    await show(person("mia"));
    const avatar = document.querySelector(".pf-person-row__avatar") as HTMLAnchorElement;
    expect(avatar.tagName).toBe("A");
    expect(avatar.getAttribute("href")).toBe("/u/mia");
    expect(avatar.getAttribute("aria-hidden")).toBe("true");
    expect(avatar.tabIndex).toBe(-1);
  });

  it("compact Follow for other people", async () => {
    await show(person("mia"), true);
    const btn = screen.getByRole("button", { name: "Follow Mia" });
    expect(btn.className).toContain("pf-follow--compact");
    expect(screen.queryByRole("link", { name: "Your profile" })).toBeNull();
  });

  it("Following state from isFollowing", async () => {
    await show(person("mia", { isFollowing: true, followers: 4 }), true);
    expect(screen.getByRole("button", { name: "Following Mia" })).toBeTruthy();
  });

  it("Your profile on your own row", async () => {
    await show(person("bob", { user: { id: viewer.id, username: "bob", displayName: "Bob", avatarUrl: null } }), true);
    const link = screen.getByRole("link", { name: "Your profile" });
    expect(link.getAttribute("href")).toBe("/me");
    expect(link.className).toBe("pf-btn pf-btn--ghost pf-btn--sm");
    expect(screen.queryByRole("button", { name: /Follow/ })).toBeNull();
  });

  it("skeleton is aria-hidden", async () => {
    await renderWith(makeClient(null), <PersonRowSkeleton />, "/");
    const sk = document.querySelector(".pf-person-row--skeleton")!;
    expect(sk.getAttribute("aria-hidden")).toBe("true");
  });
});
