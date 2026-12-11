// F043 section 0.5: GameCard history mode. Kept ASCII-only.
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { GameSummary } from "../api/types";
import { GameCard } from "../components/GameCard";
import { formatDate } from "../util";
import { WebGameProviders } from "../WebGameApp";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

const base: GameSummary = {
  id: "g1",
  title: "Kiln Clash",
  description: "",
  tags: [],
  owner: { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null },
  thumbnailUrl: null,
  plays: 12,
  ratingAvg: 0,
  ratingCount: 0,
  published: true,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  favorites: 0,
  playsWeek: 0,
  lastUpdatedAt: hoursAgo(3),
};

function wrap(children: ReactNode) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found", message: "nope" } }), { status: 404 }));
  const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
  return render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </WebGameProviders>,
  );
}

describe("GameCard F043 history mode", () => {
  it("without the new props, the card is unchanged (Updated badge within 7 days, no played line)", () => {
    const { container } = wrap(<GameCard game={base} />);
    expect(screen.getByRole("link", { name: "Play Kiln Clash, updated 3 hours ago" })).toBeTruthy();
    expect(container.querySelector(".pf-badge--updated")!.textContent).toBe("Updated");
    expect(container.querySelector(".pf-card__played")).toBeNull();
    expect(container.querySelector(".pf-card__actions")).toBeNull();
  });

  it("shows Played {timeAgo} in a time element after the owner link", () => {
    const played = new Date(Date.now() - 2 * 86400_000 - 5000).toISOString();
    const { container } = wrap(<GameCard game={{ ...base, lastUpdatedAt: null }} lastPlayedAt={played} />);
    const p = container.querySelector("p.pf-card__played")!;
    expect(p.className).toBe("pf-card__played pf-muted pf-small");
    const time = p.querySelector("time")!;
    expect(time.textContent).toBe("Played 2 days ago");
    expect(time.getAttribute("dateTime")).toBe(played);
    expect(time.getAttribute("title")).toBe(formatDate(played));
    expect(p.previousElementSibling!.classList.contains("pf-card__owner")).toBe(true);
    expect(screen.getByRole("link", { name: "Play Kiln Clash" })).toBeTruthy();
  });

  it("updatedSincePlayed shows New version with its title and link label", () => {
    const { container } = wrap(<GameCard game={base} lastPlayedAt={hoursAgo(5)} updatedSincePlayed />);
    const badge = container.querySelector(".pf-card__badge")!;
    expect(badge.textContent).toBe("New version");
    expect(badge.className).toBe("pf-badge pf-badge--updated pf-card__badge");
    expect(badge.getAttribute("aria-hidden")).toBe("true");
    expect(badge.getAttribute("title")).toBe("Updated 3 hours ago, after you last played");
    expect(screen.getByRole("link", { name: "Play Kiln Clash, updated since you last played" })).toBeTruthy();
    expect(container.querySelectorAll(".pf-card__badge")).toHaveLength(1);
  });

  it("New version without a usable lastUpdatedAt has the short title", () => {
    const { container } = wrap(<GameCard game={{ ...base, lastUpdatedAt: "junk" }} lastPlayedAt={hoursAgo(5)} updatedSincePlayed />);
    expect(container.querySelector(".pf-card__badge")!.getAttribute("title")).toBe("Updated after you last played");
  });

  it("recently updated but not since played: no badge", () => {
    const { container } = wrap(<GameCard game={base} lastPlayedAt={hoursAgo(1)} updatedSincePlayed={false} />);
    expect(container.querySelector(".pf-card__badge")).toBeNull();
    expect(screen.getByRole("link", { name: "Play Kiln Clash" })).toBeTruthy();
  });

  it("showStatus draft wins over New version", () => {
    const { container } = wrap(<GameCard game={{ ...base, published: false }} showStatus lastPlayedAt={hoursAgo(5)} updatedSincePlayed />);
    const badges = container.querySelectorAll(".pf-card__badge");
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe("Draft");
    expect(screen.getByRole("link", { name: "Play Kiln Clash, draft" })).toBeTruthy();
  });

  it("an unparseable lastPlayedAt falls back to the normal card", () => {
    const { container } = wrap(<GameCard game={base} lastPlayedAt="junk" updatedSincePlayed />);
    expect(container.querySelector(".pf-card__played")).toBeNull();
    expect(container.querySelector(".pf-card__badge")!.textContent).toBe("Updated");
  });

  it("actions render last in the body", () => {
    const { container } = wrap(
      <GameCard game={base} lastPlayedAt={hoursAgo(1)} actions={<button type="button">Remove</button>} />,
    );
    const body = container.querySelector(".pf-card__body")!;
    const last = body.lastElementChild!;
    expect(last.className).toBe("pf-card__actions");
    expect(last.previousElementSibling!.className).toBe("pf-card__meta");
    expect(last.querySelector("button")!.textContent).toBe("Remove");
  });
});
