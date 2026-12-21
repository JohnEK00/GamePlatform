import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import { Avatar, EmptyState, ErrorState } from "../components/common";
import { hashString } from "../util";
import { WebGameProviders } from "../WebGameApp";
import { PageError, PageLoading } from "../components/PageStates";

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("PageError (F034)", () => {
  it("a 404 renders the not-found page for `what`", () => {
    wrap(<PageError error={new ApiError("not_found", "Game not found", 404)} what="game" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/game not found/);
    expect(screen.getByRole("link", { name: "Get help" }).getAttribute("href")).toBe("/help");
  });

  it("a 500 renders Something went wrong as an h2 with Try again", () => {
    const onRetry = vi.fn();
    wrap(<PageError error={new ApiError("internal", "Boom", 500)} onRetry={onRetry} className="pf-post-page" />);
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("Boom")).toBeTruthy();
    const box = document.querySelector(".pf-container.pf-page.pf-post-page");
    expect(box).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("ErrorState and EmptyState (F034)", () => {
  it("status 0 says Can't reach the server", () => {
    wrap(<ErrorState error={new ApiError("network", "down", 0)} />);
    expect(screen.getByRole("heading", { level: 3, name: "Can't reach the server" })).toBeTruthy();
    expect(screen.getByText("Check your connection and try again.")).toBeTruthy();
    expect(screen.queryByText("down")).toBeNull();
  });

  it("other errors are unchanged", () => {
    wrap(<ErrorState error={new Error("nope")} headingLevel={2} />);
    expect(screen.getByRole("heading", { level: 2, name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText("nope")).toBeTruthy();
  });

  it("EmptyState headingLevel 2 renders an h2; omitted renders an h3", () => {
    wrap(
      <>
        <EmptyState title="Two" headingLevel={2} />
        <EmptyState title="Three" />
      </>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Two" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Three" })).toBeTruthy();
  });

  it("UI-POLISH-1 section 11: EmptyState headingLevel 1 renders an h1 (a whole-page state)", () => {
    wrap(<EmptyState title="Not your game" headingLevel={1} />);
    const h1 = screen.getByRole("heading", { level: 1, name: "Not your game" });
    expect(h1.closest(".pf-empty")).not.toBeNull();
  });
});

describe("Avatar (UI-POLISH-1 section 2.4)", () => {
  it("initials sit on a 30% lightness hue (white text passes 4.5:1 on every hue)", () => {
    const client = new ApiClient({ baseUrl: "http://api.test", fetch: (async () => new Response("{}")) as unknown as typeof fetch });
    render(
      <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
        <Avatar user={{ username: "yellowbird", displayName: "Yellow", avatarUrl: null }} />
      </WebGameProviders>,
    );
    const el = document.querySelector<HTMLElement>(".pf-avatar")!;
    const hue = hashString("yellowbird") % 360;
    // jsdom may normalise hsl() to rgb(), so compare against the same normalisation.
    const probe = document.createElement("span");
    probe.style.background = `hsl(${hue} 55% 30%)`;
    const old = document.createElement("span");
    old.style.background = `hsl(${hue} 55% 35%)`;
    expect(el.style.background).toBe(probe.style.background);
    expect(el.style.background).not.toBe(old.style.background);
    expect(el.textContent).toBe("Y");
  });
});

describe("PageLoading (F034)", () => {
  it("is aria-busy with a status named by label", () => {
    wrap(<PageLoading label="Loading notifications" />);
    const status = screen.getByRole("status", { name: "Loading notifications" });
    expect(status.parentElement!.getAttribute("aria-busy")).toBe("true");
    expect(status.parentElement!.className).toBe("pf-center pf-pad");
  });

  it("defaults the label to Loading", () => {
    wrap(<PageLoading />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
  });
});
